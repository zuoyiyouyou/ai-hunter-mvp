// AI Hunter 简历脱敏批量导出 API v0.4 (2026-08-19 维护者拍板, Phase 2)
//
// POST /api/candidates/batch-export
//   body: { candidateIds: string[], level: "light"|"standard"|"aggressive", format: "md"|"txt" }
//   出参:
//     - Content-Type: application/zip
//     - Content-Disposition: attachment; filename="批量简历-脱敏-{level}-{timestamp}.zip"
//     - Body: ZIP 文件 (N 个候选人简历 + 1 个 README.txt)
//
// 设计 (维护者 8/19 17:07 拍板, v0.4 Phase 2 收官):
//   - 复用 src/lib/resume-redactor.ts redactResume (v0.2 23 字段 + 5 LLM marker)
//   - 集成 D-12 阶段 1+2+4 api-errors + withAuth + traceId
//   - 零依赖 zip 实现: Node.js 内置 zlib.deflateRawSync + 自写 zip header
//     (跟 ai-hunter-deploy-tat.mjs tarfile 风格一致, 跟维护者 7/30 拍板"不新装依赖"风格一致)
//   - 跳过 rawText 缺失候选人 + README.txt 汇总, 失败不抛 (走 apiError)
//
// 实战铁律:
//   - withAuth (advisor+ 即可, 跟 v0.3 /export 一致)
//   - 失败不抛, 走 apiError (D-12 阶段 1)
//   - 缺 rawText → 跳过 + 在 README.txt 标 skipped (不阻塞整体导出)
//   - candidateIds 为空 / > 50 → 400 validation_error
//   - maxDuration = 120 (批量场景, 跟 v0.3 /export 单条 60s 区分)
//   - traceId 头透传 (D-12 阶段 4)
//   - 0 emoji (维护者 7/30 拍板)
//
// 关联:
//   - resume-redactor.ts: redactResume 函数 (v0.2 23 字段 + 5 LLM marker)
//   - api-errors.ts: apiError / handleApiError (D-12 阶段 1+4)
//   - with-auth.ts: withAuth (D-12 阶段 2+4)
//   - trace-id.ts: getOrGenTraceId (D-12 阶段 4)
//   - v0.3 单条导出: src/app/api/candidates/[id]/export/route.ts
//   - Phase 3: 跟 /api/candidates/[id]/export-feishu 配套 (v0.4 收官)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/with-auth";
import { apiError, handleApiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import {
  redactResume,
  VALID_REDACT_LEVELS,
  type RedactLevel,
  type RedactResult,
} from "@/lib/resume-redactor";
import { deflateRawSync } from "zlib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 120s timeout (批量场景, 跟 v0.3 /export 60s 区分; 50 候选人 × 23 字段 + LLM aggressive 兜底)
export const maxDuration = 120;

// ============== 常量 ==============

const MAX_CANDIDATES = 50;
const VALID_FORMATS = ["md", "txt"] as const;
type ExportFormat = (typeof VALID_FORMATS)[number];

const REDACT_LEVEL_DESCRIPTIONS: Record<RedactLevel, string> = {
  light: "仅手机号 (1 字段)",
  standard: "手机 + 邮箱 + 身份证 + 住址 (8 字段, v0.2 默认)",
  aggressive: "全部 PII + 公司/学校 + LLM 智能识别 5 类 (23 字段, v0.2 LLM 档)",
};

/** DOS 时间格式 (2024-01-01 12:00:00) - 启动时初始化, 整个进程复用 */
const DOS_TIME = (() => {
  const d = new Date();
  const time =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    (Math.floor(d.getSeconds() / 2) & 0x1f);
  const date =
    (((d.getFullYear() - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0xf) << 5) |
    (d.getDate() & 0x1f);
  return { time, date };
})();

// ============== zip helper (零依赖) ==============

interface ZipEntry {
  name: string;
  content: Buffer;
}

/**
 * 构造 ZIP 文件 (零依赖, 用 Node.js 内置 zlib.deflateRawSync)
 *   - 每个文件: Local File Header + filename + compressed data + Data Descriptor
 *   - 最后: Central Directory File Header × N + End of Central Directory Record
 *   - compression method: 8 (deflate, raw)
 *   - 不支持目录/加密/分卷 (跟 ai-hunter-deploy-tat.mjs tarfile 风格一致)
 *
 * 参考: https://pkwarefiles.azureedge.net/webdocs/c/APPNOTE.TXT (PKWARE APPNOTE 6.3.10)
 */
interface ZipMeta {
  name: string;
  crc32: number;
  csize: number;
  size: number;
  offset: number;
}

function buildZip(entries: ZipEntry[]): Buffer {
  const localHeaders: Buffer[] = [];
  const metas: ZipMeta[] = [];
  let offset = 0;

  // 第 1 轮: 生成 local header + 压缩数据, 记录 meta
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.content);
    const crc32 = computeCrc32(entry.content);
    const size = entry.content.length;
    const csize = compressed.length;

    // Local File Header (30 bytes + name)
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0); // signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // compression: deflate
    local.writeUInt16LE(DOS_TIME.time, 10);
    local.writeUInt16LE(DOS_TIME.date, 12);
    local.writeUInt32LE(crc32, 14);
    local.writeUInt32LE(csize, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra field length
    nameBuf.copy(local, 30);

    localHeaders.push(local, compressed);
    metas.push({ name: entry.name, crc32, csize, size, offset });
    offset += local.length + compressed.length;
  }

  // 第 2 轮: 用 meta 生成 central header (crc32/size 复用, 0 重复计算)
  const centralHeaders: Buffer[] = [];
  for (const m of metas) {
    const nameBuf = Buffer.from(m.name, "utf8");
    // Central Directory File Header (46 bytes + name)
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10); // compression
    central.writeUInt16LE(DOS_TIME.time, 12);
    central.writeUInt16LE(DOS_TIME.date, 14);
    central.writeUInt32LE(m.crc32, 16);
    central.writeUInt32LE(m.csize, 20);
    central.writeUInt32LE(m.size, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(m.offset, 42);
    nameBuf.copy(central, 46);

    centralHeaders.push(central);
  }

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(
    centralHeaders.reduce((s, b) => s + b.length, 0),
    12
  );
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

/** CRC-32 (跟 zlib.crc32 一致, Node 22 < zlib.crc32 不可用, 自己实现) */
const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * 计算 Buffer 的 CRC-32 (PKZIP 多项式 0xedb88320)
 *   - 用查表法, O(n) 时间 O(1) 空间
 *   - 与 zlib.crc32 完全一致 (Node 22 之前 zlib 无 crc32)
 */
function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ============== md/txt header (跟 v0.3 export route 风格一致) ==============

const MD_HEADER = (params: {
  candidateName: string;
  level: RedactLevel;
  fieldCount: number;
  generatedAt: string;
  traceId: string;
}) => `# ${params.candidateName} · 简历 (脱敏版)

- 脱敏档位: ${params.level} (${REDACT_LEVEL_DESCRIPTIONS[params.level]})
- 脱敏字段数: ${params.fieldCount}
- 生成时间: ${params.generatedAt}
- 跟踪 ID: ${params.traceId} (反馈问题时附上)

`;

const TXT_HEADER = (params: {
  candidateName: string;
  level: RedactLevel;
  fieldCount: number;
  generatedAt: string;
  traceId: string;
}) => `${params.candidateName} 简历 (脱敏版)
=====================================
脱敏档位: ${params.level} (${REDACT_LEVEL_DESCRIPTIONS[params.level]})
脱敏字段数: ${params.fieldCount}
生成时间: ${params.generatedAt}
跟踪 ID: ${params.traceId} (反馈问题时附上)

`;

// ============== POST 端点 ==============

export const POST = withAuth(async (req: NextRequest, _user) => {
  // D-12 阶段 4: trace id (跟 withAuth 内 traceId 一致, 二次透传)
  const traceId = getOrGenTraceId(req);

  // 1) 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return apiError(
      "validation_error",
      "invalid_json",
      "请求体必须是 JSON",
      400,
      undefined,
      traceId
    );
  }
  const candidateIds = body?.candidateIds;
  const levelRaw = body?.level || "standard";
  const formatRaw = body?.format || "md";

  // 2) 校验
  if (!Array.isArray(candidateIds) || candidateIds.length === 0) {
    return apiError(
      "validation_error",
      "missing_candidates",
      "candidateIds 必须是非空数组",
      400,
      undefined,
      traceId
    );
  }
  if (candidateIds.length > MAX_CANDIDATES) {
    return apiError(
      "validation_error",
      "invalid_query",
      `candidateIds 最多 ${MAX_CANDIDATES} 个, 实际 ${candidateIds.length}`,
      400,
      { max: MAX_CANDIDATES, actual: candidateIds.length },
      traceId
    );
  }
  if (!VALID_REDACT_LEVELS.includes(levelRaw as RedactLevel)) {
    return apiError(
      "validation_error",
      "invalid_query",
      `level 应为 light/standard/aggressive, 实际 '${levelRaw}'`,
      400,
      { validLevels: VALID_REDACT_LEVELS },
      traceId
    );
  }
  if (!VALID_FORMATS.includes(formatRaw as ExportFormat)) {
    return apiError(
      "validation_error",
      "invalid_query",
      `format 应为 md/txt, 实际 '${formatRaw}'`,
      400,
      { validFormats: VALID_FORMATS },
      traceId
    );
  }
  const level = levelRaw as RedactLevel;
  const format = formatRaw as ExportFormat;

  // 3) 批量查候选人 (id + name + rawText)
  let candidates: Array<{ id: string; name: string; rawResumeText: string | null }>;
  try {
    candidates = await prisma.candidate.findMany({
      where: { id: { in: candidateIds } },
      select: { id: true, name: true, rawResumeText: true },
    });
  } catch (e: any) {
    return handleApiError(
      e,
      "api/candidates/batch-export POST",
      "db_failed",
      traceId
    );
  }

  // 4) 逐个 redactResume + 收集 zip entries
  // 实战铁律: 缺 rawText 不抛错, 跳过 + README 标 skipped (D-12 失败不抛)
  const zipEntries: ZipEntry[] = [];
  const skipped: Array<{ id: string; name: string; reason: string }> = [];
  const generatedAt = new Date().toISOString();
  for (const c of candidates) {
    if (!c.rawResumeText || c.rawResumeText.trim().length === 0) {
      skipped.push({ id: c.id, name: c.name, reason: "无简历文本" });
      continue;
    }
    let redacted: RedactResult;
    try {
      redacted = await redactResume(c.rawResumeText, { level });
    } catch (e: any) {
      skipped.push({
        id: c.id,
        name: c.name,
        reason: `redact 失败: ${e?.message || e}`,
      });
      continue;
    }
    // 文件名清洗: 保留 ASCII word + 中文 + 短横线, 其余替换为 _
    const safeName = c.name.replace(/[^\w\u4e00-\u9fa5-]/g, "_") || c.id;
    const filename = `${safeName}-脱敏简历-${level}.${format}`;
    const header = format === "md" ? MD_HEADER : TXT_HEADER;
    const content = Buffer.from(
      header({
        candidateName: c.name,
        level,
        fieldCount: redacted.fieldCount,
        generatedAt,
        traceId,
      }) + redacted.redactedText,
      "utf8"
    );
    zipEntries.push({ name: filename, content });
  }

  // 5) 写 README (跟 zipEntries 一起打包)
  const readmeLines = [
    "AI Hunter 简历批量脱敏导出",
    "=====================================",
    `生成时间: ${generatedAt}`,
    `脱敏档位: ${level} (${REDACT_LEVEL_DESCRIPTIONS[level]})`,
    `格式: ${format}`,
    `候选人总数: ${candidateIds.length}`,
    `成功导出: ${zipEntries.length}`,
    `跳过: ${skipped.length}`,
    `跟踪 ID: ${traceId}`,
    "",
  ];
  if (skipped.length > 0) {
    readmeLines.push("跳过的候选人:");
    for (const s of skipped) {
      readmeLines.push(`- ${s.name} (${s.id}): ${s.reason}`);
    }
    readmeLines.push("");
  }
  readmeLines.push("转发客户前请二次审核");
  zipEntries.push({
    name: "README.txt",
    content: Buffer.from(readmeLines.join("\n"), "utf8"),
  });

  // 6) 打包 zip
  const zipBuffer = buildZip(zipEntries);

  // 7) 返 NextResponse (浏览器下载) - Buffer 转 Uint8Array 满足 BodyInit 类型
  const safeTimestamp = generatedAt.replace(/[:.]/g, "-");
  return new NextResponse(new Uint8Array(zipBuffer), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      // 2026-12-15 修: 响应头只能放 ASCII (中文文件名会抛 ByteString 错, 导出 500);
      //   ASCII 兜底名 + RFC 5987 filename* 传中文名。
      "Content-Disposition": `attachment; filename="resumes-${level}-${safeTimestamp}.zip"; filename*=UTF-8''${encodeURIComponent(`批量简历-脱敏-${level}-${safeTimestamp}.zip`)}`,
      "X-Trace-Id": traceId,
      // 成功导出数 (不含 README)
      "X-Export-Count": String(zipEntries.length - 1),
      "X-Export-Skipped": String(skipped.length),
    },
  });
});
