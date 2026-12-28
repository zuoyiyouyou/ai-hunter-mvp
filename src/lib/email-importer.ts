// AI Hunter · 简历邮箱 IMAP 自动入库 (v0.8.42 / M3 阶段一 / P1-6)
//
// 数据流:
//   cron /api/cron/import-email-candidates (每 5min, 维护者拍板)
//     → imapflow.connect(IMAP 简历邮箱)
//     → mailBox.fetch 拉未读邮件
//     → 过滤: 主题含"简历"/"resume"/"候选人" 关键字 (configurable)
//     → 解析附件 PDF/DOCX
//     → 调 parseResume (LLM 30 字段)
//     → 调 importCandidate (dedup + create)
//     → 标记邮件已读 (避免重复拉)
//
// 设计 (维护者 2026-08-03 拍板, M3 阶段一):
//   1. **凭证 env** — IMAP_HOST / IMAP_USER / IMAP_PASSWORD (跟 feishu 凭证同套)
//   2. **缺凭证 graceful** — 走 imap_not_configured 静默返, 不报错 (跟 CalDAV 一样)
//   3. **串行处理** — 多封邮件一个个处理, 不并发 (避免 prisma + sqlite 锁)
//   4. **失败不抛** — 单封邮件失败写 log, 继续下封, 整轮返 ok + 失败计数
//   5. **只处理最近 N 封** — 防止积压邮件一次性跑崩 server, 默认 10 封
//   6. **标记已读** — 跑过的邮件 setFlag('\\Seen'), 下次 cron 跳过
//
// 复用:
//   - candidate-importer.ts: importCandidate (dedup + create)
//   - resume-parser.ts: parseResume (LLM 30 字段)
//   - prisma.ts: 直接写库

import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { prisma } from "./prisma";
import { parseResumeFromInput } from "./resume-parser";
import { importCandidate, type ImportSource } from "./candidate-importer";

// ============== 类型 ==============

export interface EmailImporterConfig {
  /** IMAP host (e.g. imap.feishu.cn) */
  host: string;
  /** IMAP port (default 993) */
  port: number;
  /** IMAP user (e.g. resume@company.com) */
  user: string;
  /** IMAP password (邮箱密码 / app password) */
  password: string;
  /** TLS (default true) */
  tls: boolean;
  /** 收件箱目录 (default "INBOX") */
  mailbox: string;
  /** 主题关键字过滤 (default ["简历", "resume", "候选人"]) */
  subjectKeywords: string[];
  /** 单次最多处理封数 (default 10) */
  batchSize: number;
  /** workspaceId (default ws-demo-001) */
  workspaceId?: string;
  /** ownerId (default u-1) */
  ownerId?: string;
}

export interface EmailImportResult {
  ok: boolean;
  config: { host: string; user: string; mailbox: string } | null;
  fetched: number;
  imported: ImportEmailItem[];
  failed: { messageId: string; subject: string; error: string }[];
  skipped: { messageId: string; subject: string; reason: string }[];
  durationMs: number;
  error?: string;
}

export interface ImportEmailItem {
  messageId: string;
  subject: string;
  from: string;
  candidateId?: string;
  duplicateId?: string;
  skipped?: string;
  durationMs: number;
}

const DEFAULT_CONFIG: Partial<EmailImporterConfig> = {
  port: 993,
  tls: true,
  mailbox: "INBOX",
  subjectKeywords: ["简历", "resume", "Resume", "RESUME", "候选人", "candidate", "Candidate"],
  batchSize: 10,
};

// ============== 默认配置 (从 env) ==============

function getDefaultConfig(): EmailImporterConfig | null {
  const host = process.env.IMAP_HOST;
  const user = process.env.IMAP_USER;
  const password = process.env.IMAP_PASSWORD;
  if (!host || !user || !password) {
    return null;
  }
  return {
    host,
    port: parseInt(process.env.IMAP_PORT || "993", 10),
    user,
    password,
    tls: process.env.IMAP_TLS !== "false",
    mailbox: process.env.IMAP_MAILBOX || "INBOX",
    subjectKeywords: (process.env.IMAP_SUBJECT_KEYWORDS || "简历,resume,候选人,candidate").split(",").map((s) => s.trim()),
    batchSize: parseInt(process.env.IMAP_BATCH_SIZE || "10", 10),
  };
}

// ============== 主入口 ==============

/**
 * 跑一次简历邮箱扫描 + 导入
 * @returns EmailImportResult
 */
export async function runEmailImporter(
  configOverride?: Partial<EmailImporterConfig>
): Promise<EmailImportResult> {
  const startedAt = Date.now();
  const cfg: EmailImporterConfig | null = (() => {
    const base = getDefaultConfig();
    if (!base) return null;
    return { ...base, ...(configOverride || {}), ...DEFAULT_CONFIG } as EmailImporterConfig;
  })();

  if (!cfg) {
    return {
      ok: false,
      config: null,
      fetched: 0,
      imported: [],
      failed: [],
      skipped: [],
      durationMs: Date.now() - startedAt,
      error: "imap_not_configured",
    };
  }

  const imported: ImportEmailItem[] = [];
  const failed: EmailImportResult["failed"] = [];
  const skipped: EmailImportResult["skipped"] = [];
  let fetched = 0;

  // 1) 连 IMAP
  let client: ImapFlow | null = null;
  try {
    client = new ImapFlow({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.tls,
      auth: { user: cfg.user, pass: cfg.password },
      logger: false,
    });
    await client.connect();
  } catch (e: any) {
    return {
      ok: false,
      config: { host: cfg.host, user: cfg.user, mailbox: cfg.mailbox },
      fetched: 0,
      imported: [],
      failed: [],
      skipped: [],
      durationMs: Date.now() - startedAt,
      error: `imap_connect_failed: ${e?.message || "unknown"}`,
    };
  }

  // 2) 拉未读邮件
  try {
    const lock = await client.getMailboxLock(cfg.mailbox);
    try {
      // 拉最近 N 封 unseen
      const uids = await client.search({ seen: false }, { uid: true });
      const uidsToProcess = (uids || []).slice(0, cfg.batchSize);
      fetched = uidsToProcess.length;

      for (const uid of uidsToProcess) {
        const itemStart = Date.now();
        // 抓邮件源数据
        const msg = await client.fetchOne(String(uid), {
          source: true,
          envelope: true,
        }, { uid: true });
        if (!msg || !msg.source) {
          skipped.push({
            messageId: `uid-${uid}`,
            subject: "(unknown)",
            reason: "fetch_failed",
          });
          continue;
        }

        // 解析邮件
        const parsed = await simpleParser(msg.source as Buffer);
        const subject = parsed.subject || "(无主题)";
        const from = parsed.from?.text || "(未知发件人)";
        const messageId = parsed.messageId || `uid-${uid}`;

        // 主题过滤
        const subjectMatch = cfg.subjectKeywords.some((kw) => subject.toLowerCase().includes(kw.toLowerCase()));
        if (!subjectMatch) {
          skipped.push({ messageId, subject, reason: "subject_not_match" });
          // 标记已读,避免下次再扫
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }).catch(() => {});
          continue;
        }

        // 找附件
        const attachments = parsed.attachments || [];
        if (attachments.length === 0) {
          skipped.push({ messageId, subject, reason: "no_attachments" });
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }).catch(() => {});
          continue;
        }

        // 取第一个支持的附件 (PDF / DOCX / 文本简历)
        const resumeAttachment = attachments.find(
          (a) =>
            a.contentType?.includes("pdf") ||
            a.contentType?.includes("officedocument") ||
            a.contentType?.includes("text") ||
            a.filename?.toLowerCase().endsWith(".pdf") ||
            a.filename?.toLowerCase().endsWith(".docx") ||
            a.filename?.toLowerCase().endsWith(".txt")
        );
        if (!resumeAttachment) {
          skipped.push({ messageId, subject, reason: "no_supported_attachment" });
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }).catch(() => {});
          continue;
        }

        // 3) 调 parseResume (LLM 30 字段)
        const contentBase64 = resumeAttachment.content?.toString("base64") || "";
        const isPdf = resumeAttachment.contentType?.includes("pdf") || resumeAttachment.filename?.toLowerCase().endsWith(".pdf");
        const isDocx = resumeAttachment.contentType?.includes("officedocument") || resumeAttachment.filename?.toLowerCase().endsWith(".docx");
        const parseSource: "pdf" | "docx" | "manual" = isPdf ? "pdf" : isDocx ? "docx" : "manual";

        let parsedResume;
        try {
          parsedResume = await parseResumeFromInput({
            source: parseSource,
            content: "",
            contentBase64,
            sourceUrl: `email://${messageId}`,
          });
        } catch (e: any) {
          failed.push({
            messageId,
            subject,
            error: `parse_failed: ${e?.message || "unknown"}`,
          });
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }).catch(() => {});
          continue;
        }

        // 4) 调 importCandidate
        const result = await importCandidate({
          parsed: parsedResume,
          source: "email" as ImportSource,
          workspaceId: cfg.workspaceId,
          ownerId: cfg.ownerId,
          sourceRef: messageId,
          rawText: parsed.text || undefined,
        });

        // 5) 标记已读
        await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }).catch(() => {});

        const item: ImportEmailItem = {
          messageId,
          subject,
          from,
          candidateId: result.candidateId,
          duplicateId: result.duplicateId,
          skipped: result.skipped,
          durationMs: Date.now() - itemStart,
        };
        if (result.candidateId) {
          imported.push(item);
        } else if (result.duplicateId) {
          item.skipped = `duplicate_${result.dedupField || "match"}`;
          skipped.push({
            messageId,
            subject,
            reason: `duplicate_${result.dedupField || "match"}`,
          });
        } else {
          failed.push({ messageId, subject, error: result.error || "unknown" });
        }
      }
    } finally {
      lock.release();
    }
  } catch (e: any) {
    return {
      ok: false,
      config: { host: cfg.host, user: cfg.user, mailbox: cfg.mailbox },
      fetched,
      imported,
      failed: [{ messageId: "(batch)", subject: "(batch)", error: e?.message || "fetch_failed" }],
      skipped,
      durationMs: Date.now() - startedAt,
      error: e?.message || "imap_fetch_failed",
    };
  } finally {
    try { await client.logout(); } catch {}
  }

  return {
    ok: failed.length === 0,
    config: { host: cfg.host, user: cfg.user, mailbox: cfg.mailbox },
    fetched,
    imported,
    failed,
    skipped,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * 快速测试 IMAP 连接 (settings/email-importer/test 按钮)
 */
export async function testEmailConnection(
  configOverride?: Partial<EmailImporterConfig>
): Promise<{
  ok: boolean;
  message: string;
  config: { host: string; user: string; mailbox: string } | null;
  error?: string;
}> {
  const cfg: EmailImporterConfig | null = (() => {
    const base = getDefaultConfig();
    if (!base) return null;
    return { ...base, ...(configOverride || {}), ...DEFAULT_CONFIG } as EmailImporterConfig;
  })();

  if (!cfg) {
    return {
      ok: false,
      message: "IMAP 凭证未配置 (env IMAP_HOST / IMAP_USER / IMAP_PASSWORD)",
      config: null,
      error: "imap_not_configured",
    };
  }

  let client: ImapFlow | null = null;
  try {
    client = new ImapFlow({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.tls,
      auth: { user: cfg.user, pass: cfg.password },
      logger: false,
    });
    await client.connect();
    const lock = await client.getMailboxLock(cfg.mailbox);
    try {
      // 看下未读数
      const uids = await client.search({ seen: false }, { uid: true });
      const unreadCount = Array.isArray(uids) ? uids.length : 0;
      return {
        ok: true,
        message: `连接成功, ${cfg.mailbox} 有 ${unreadCount} 封未读邮件`,
        config: { host: cfg.host, user: cfg.user, mailbox: cfg.mailbox },
      };
    } finally {
      lock.release();
    }
  } catch (e: any) {
    return {
      ok: false,
      message: `连接失败: ${e?.message || "unknown"}`,
      config: { host: cfg.host, user: cfg.user, mailbox: cfg.mailbox },
      error: e?.message || "test_failed",
    };
  } finally {
    try { await client?.logout(); } catch {}
  }
}
