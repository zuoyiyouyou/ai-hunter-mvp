// AI Hunter · 简历批量导入卡片 (2026-12-11, 2026-12-18 重做)
//
// 维护者 12-11: 「现在简历录入不支持批量录入吗, 比如一批 PDF 一起录入」
//
// 2026-12-18 (维护者): 「批量录入简历入口太隐蔽, 太难找, 而且试了, 不能多份录入」。
//   查到的两个真问题:
//   1) 入口: 收起态只是个浅色描边小按钮, 挤在「录入简历」旁边 → 改成实心主按钮、
//      放在页面标题下方的导入栏里打头; 收起的按钮也支持直接把文件拖上去。
//   2) 多份录入:
//      a) 旧版只有一个 timer/一个 jobId —— 上一批解析慢 (实测有 73 秒的) 还在轮询时,
//         再传新一批, 旧批次的轮询响应会把表格覆盖回旧那一份 ⇒ 看起来"只有一份"。
//         现在每个作业独立计时器 + 只写自己那批的行, 过期响应直接丢。
//      b) 旧版再传一次会清空上一批 ⇒ 现在支持**分次追加**: 多次选/拖都并入同一张表。
//      c) 单份录入卡片拖入多份只取 files[0] ⇒ 现在转交给本卡片。
//
// 流程 (与单份录入卡片并存, 不共用代码):
//   1) 选多个文件 (或把多个文件拖进来) → POST /api/resume/batch-import (一次最多 20 份)
//   2) 后台并发处理: 抽文本 → 正则优先解析 (置信度不够才调 AI) → 查重; 前端轮询 GET /api/resume/batch-import?jobId=
//   3) 表格列出每份的结果 (姓名/公司/职位/是否重复/状态), **顾问勾选后才入库**
//   4) 逐条 POST /api/extension/ingest (mode=create) —— 复用已上线的写入路径, 不另写一套
//      2026-12-18 (维护者): 「简历重复, 但有时候想把最新简历录入, 覆盖旧的简历」
//      → 查重命中的行可**手动勾选**, 勾上后走 mode=update 原地覆盖旧档案 (旧原文由服务端存进
//        rawResumeHistory), 不重复的照旧 mode=create; 覆盖前弹一次确认。
//
// 铁律:
//   - 写操作必须由人点 (批量也只到"勾选"这一步, 入库是逐条显式触发)
//   - 查重命中的默认不勾选 (免得顺手把同一个人录成新档案), 但可手动勾选做覆盖更新
//   - 没抽到姓名的也不勾 (ingest 对空姓名 400 missing_name), 表格里能直接补, 补完自动勾上

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BATCH_IMPORT_EVENT } from "@/lib/batch-import-event";
import { Button } from "@/components/ds";
import {
  DEFAULT_DUPLICATE_STRATEGY,
  DUPLICATE_STRATEGY_OPTIONS,
  type DuplicateStrategy,
} from "@/lib/csv-parse";
import {
  IMPORT_DROPZONE_ACTIVE_STYLE,
  IMPORT_DROPZONE_STYLE,
  IMPORT_FILE_BTN_STYLE,
  IMPORT_FOOTER_STYLE,
  IMPORT_HELPER_COPY,
  IMPORT_HELPER_ROW_STYLE,
  IMPORT_HELPER_TEXT_STYLE,
  IMPORT_PANEL_ACTION_STYLE,
  IMPORT_PANEL_HEAD_STYLE,
  IMPORT_PANEL_STYLE,
  IMPORT_PANEL_TITLE_STYLE,
} from "./import-panel-styles";

interface BatchItem {
  /** `${jobId}:${index}` 跨批次唯一 (支持多次上传并到同一张表) */
  uid: string;
  index: number;
  fileName: string;
  status: "pending" | "extracting" | "parsing" | "done" | "error";
  chars: number;
  error?: string;
  parsed?: any;
  parsePath?: "regex" | "llm";
  confidence?: number;
  dup?: { isDuplicate: boolean; candidate?: { id: string; name: string; currentCompany?: string } };
  imported?: boolean;
  /** true = 本次是覆盖更新已有候选人 (重复行手动勾选), 不是新建 */
  updatedExisting?: boolean;
  /** 品聘三策略导入返回的动作 (replace/attach 走 /api/candidates/import 时回填) */
  importAction?: "created" | "replaced" | "attached" | "skipped";
  importedId?: string;
  importError?: string;
}

const STATUS_TEXT: Record<string, string> = {
  pending: "排队中",
  extracting: "读文件",
  parsing: "解析中",
  done: "待入库",
  error: "失败",
};

/** 一张表里最多保留的份数 (与后端单次上限一致) */
const MAX_FILES = 20;
/** 单次上传体积上限 (Next.js 请求体 10MB 硬限, 留 1MB 给 multipart 包装) */
const MAX_UPLOAD_BYTES = 9 * 1024 * 1024;

export function BatchResumeImport({
  onImported,
  inline,
  defaultOpen,
  controlledOpen,
  hideLauncher,
  onRequestOpenChange,
  onCountChange,
}: {
  onImported?: (id: string) => void;
  inline?: boolean;
  /** 从工作台快捷入口 (?import=batch) 进来时直接展开 */
  defaultOpen?: boolean;
  /** 受控展开 (导入栏页签切换用); 不传则用组件内部状态 */
  controlledOpen?: boolean;
  /** true = 不渲染收起态按钮 (导入栏自带页签), 只渲染展开面板 —— 外层用 display 切换保活 */
  hideLauncher?: boolean;
  /** 组件内部要展开/收起时通知外层 (拖入 / 收起按钮 / 外部事件转交) */
  onRequestOpenChange?: (open: boolean) => void;
  /** 表格份数变化时通知外层 (页签副标题显示已添加 N 份) */
  onCountChange?: (count: number) => void;
}) {
  const [openState, setOpenState] = useState(!!defaultOpen);
  // hideLauncher 时由外层页签控制显隐 (display:none 保活), 面板本身始终渲染, 切回不丢表格
  const open = hideLauncher ? true : (controlledOpen ?? openState);
  const requestOpenRef = useRef(onRequestOpenChange);
  requestOpenRef.current = onRequestOpenChange;
  const requestOpen = (v: boolean) => {
    if (controlledOpen === undefined) setOpenState(v);
    requestOpenRef.current?.(v);
  };
  const openPanel = () => {
    setOpenState(true);
    requestOpenRef.current?.(true);
  };
  const [items, setItems] = useState<BatchItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  /** 正在上传 (POST 还没返回): 防重复提交 */
  const [uploading, setUploading] = useState(false);
  /**
   * 2026-12-28 品聘借鉴 (第 7 项): 重复简历处理策略
   *   skip(默认)=重复简历不入库 / replace=替换旧简历且原简历存附件 / attach=重复简历存为原简历附件
   */
  const [strategy, setStrategy] = useState<DuplicateStrategy>(DEFAULT_DUPLICATE_STRATEGY);

  // 每个作业各一个计时器; 过期/清空后一律丢弃迟到响应
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const activeJobs = useRef<Set<string>>(new Set());
  /** 表格行顺序: uid 列表 (追加时按上传顺序排) */
  const orderRef = useRef<string[]>([]);
  const mounted = useRef(true);
  const uploadRef = useRef<(files: File[]) => void>(() => {});

  useEffect(() => {
    mounted.current = true;
    // 单份录入卡片收到多份文件时会转交过来
    const onBatch = (ev: Event) => {
      const files = (ev as CustomEvent<{ files?: File[] }>).detail?.files;
      if (!files || !files.length) return;
      // 单份卡片转交多份文件 → 展开并通知外层切到「批量导入简历」页签
      setOpenState(true);
      requestOpenRef.current?.(true);
      uploadRef.current(files);
    };
    window.addEventListener(BATCH_IMPORT_EVENT, onBatch);
    return () => {
      window.removeEventListener(BATCH_IMPORT_EVENT, onBatch);
      mounted.current = false;
      for (const t of Object.values(timers.current)) clearTimeout(t);
      timers.current = {};
      activeJobs.current.clear();
    };
  }, []);

  const countCbRef = useRef(onCountChange);
  countCbRef.current = onCountChange;
  useEffect(() => {
    countCbRef.current?.(items.length);
  }, [items.length]);

  const poll = async (id: string) => {
    if (!activeJobs.current.has(id)) return;
    try {
      const r = await fetch(`/api/resume/batch-import?jobId=${encodeURIComponent(id)}`, {
        credentials: "same-origin",
      });
      const j = await r.json();
      // 已经清空 / 组件已卸载 → 迟到响应不写状态
      if (!mounted.current || !activeJobs.current.has(id)) return;
      if (!j?.ok) {
        setError(j?.message || "读取进度失败");
        activeJobs.current.delete(id);
        delete timers.current[id];
        return;
      }
      const jobItems: any[] = j.job.items || [];
      // 只更新这一批的行, 其它批次的行保持原样 (旧版会整表覆盖成旧那一份)
      setItems((prev) => {
        const byUid = new Map(prev.map((it) => [it.uid, it]));
        for (const it of jobItems) {
          const uid = `${id}:${it.index}`;
          byUid.set(uid, { ...it, uid });
        }
        return orderRef.current
          .map((u) => byUid.get(u))
          .filter(Boolean) as BatchItem[];
      });
      if (j.job.status === "running") {
        timers.current[id] = setTimeout(() => poll(id), 1500);
      } else {
        // 作业结束: 默认勾"解析成功 + 不重复 + 有姓名"的
        // (没有姓名的不能勾 —— ingest 对空姓名直接 400 missing_name, 勾了也是白勾)
        // 只往 selected 里加, 不清掉其它批次/用户已勾的项
        activeJobs.current.delete(id);
        delete timers.current[id];
        setSelected((prev) => {
          const next = new Set(prev);
          for (const it of jobItems) {
            if (it.status === "done" && !it.dup?.isDuplicate && (it.parsed?.name || "").trim()) {
              next.add(`${id}:${it.index}`);
            }
          }
          return next;
        });
      }
    } catch (e: any) {
      if (mounted.current && activeJobs.current.has(id)) {
        setError(String(e?.message || e).slice(0, 120));
        activeJobs.current.delete(id);
        delete timers.current[id];
      }
    }
  };

  const upload = async (files: File[]) => {
    if (!files.length) return;
    if (uploading) return;
    setError(null);

    // 累计上限: 只数"还没入库"的行 (已入库的可先点清空再传)
    const pendingCount = items.filter((it) => !it.imported).length;
    if (pendingCount + files.length > MAX_FILES) {
      setError(
        `列表里还有 ${pendingCount} 份未入库, 再加 ${files.length} 份会超过一次 ${MAX_FILES} 份上限。请先入库并点「清空列表」，或分两批上传。`,
      );
      return;
    }
    const totalSize = files.reduce((s, f) => s + f.size, 0);
    if (totalSize > MAX_UPLOAD_BYTES) {
      setError(
        `这一批总共 ${(totalSize / 1024 / 1024).toFixed(1)}MB, 超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上传上限, 请分批上传`,
      );
      return;
    }

    setUploading(true);
    try {
      const fd = new FormData();
      for (const f of files) fd.append("files", f);
      const r = await fetch("/api/resume/batch-import", { method: "POST", body: fd, credentials: "same-origin" });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || `上传失败 (http ${r.status})`);
        return;
      }
      const id: string = j.jobId;
      activeJobs.current.add(id);
      // 先把选中的 N 份立刻占位进表 (不用等第一次轮询), 然后再轮询回填解析结果
      const placeholders: BatchItem[] = files.map((f, i) => ({
        uid: `${id}:${i}`,
        index: i,
        fileName: f.name,
        status: "pending" as const,
        chars: 0,
      }));
      orderRef.current = [...orderRef.current, ...placeholders.map((p) => p.uid)];
      if (mounted.current) setItems((prev) => [...prev, ...placeholders]);
      poll(id);
    } catch (e: any) {
      if (mounted.current) setError(String(e?.message || e).slice(0, 120));
    } finally {
      if (mounted.current) setUploading(false);
    }
  };
  uploadRef.current = upload;

  const importSelected = async () => {
    if (selected.size === 0) return;
    const targets = items.filter(
      (it) => selected.has(it.uid) && it.status === "done" && it.parsed && !it.imported,
    );
    if (targets.length === 0) return;

    // 2026-12-18 (维护者): 「简历重复, 但有时候想把最新简历录入, 覆盖旧的简历」
    //   被勾选的重复行走 mode=update 原地覆盖旧 candidate (旧的 rawResumeText 由服务端归档到
    //   rawResumeHistory); 不重复的照旧 mode=create。覆盖前确认一次, 免得误勾改掉别人档案。
    // 2026-12-28 品聘借鉴 (第 7 项): 选 replace / attach 策略时, 勾选的重复行改走
    //   /api/candidates/import (replace=替换旧简历且原简历存附件, attach=重复简历存为原简历附件);
    //   默认 skip 策略完全保留现有行为 (重复行不自动勾, 手动勾选仍可覆盖旧档案)。
    const overwriteTargets = targets.filter((t) => t.dup?.isDuplicate && t.dup.candidate?.id);
    if (overwriteTargets.length > 0 && strategy !== "attach") {
      const names = overwriteTargets
        .map((t) => t.dup?.candidate?.name || t.parsed?.name || t.fileName)
        .join("、");
      const ok = window.confirm(
        strategy === "replace"
          ? `将用本次简历替换以下已有候选人的简历（原简历会存为附件，旧简历原文也会存进历史）：\n${names}\n\n确定替换 ${overwriteTargets.length} 份吗？`
          : `将用本次简历覆盖以下已有候选人的档案（旧简历原文会存进历史）：\n${names}\n\n确定覆盖 ${overwriteTargets.length} 份吗？`,
      );
      if (!ok) return;
    }

    setError(null);
    setBusy(true);
    for (const target of targets) {
      const uid = target.uid;
      const overwriteId =
        target.dup?.isDuplicate && target.dup?.candidate?.id ? target.dup.candidate.id : null;

      // 策略 replace / attach 且命中重复: 走品聘三策略导入 API
      if (overwriteId && strategy !== "skip") {
        try {
          const r = await fetch("/api/candidates/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              candidates: [target.parsed],
              dedupStrategy: strategy,
              source: "ColdCall",
            }),
          });
          const j = await r.json().catch(() => null);
          const res = j?.results?.[0];
          if (r.ok && j?.ok && res && res.action !== "failed") {
            const newId = res.candidateId || overwriteId || "";
            setItems((prev) =>
              prev.map((it) =>
                it.uid === uid
                  ? {
                      ...it,
                      imported: true,
                      importedId: newId,
                      updatedExisting: res.action === "replaced",
                      importAction: res.action,
                      importError: undefined,
                    }
                  : it,
              ),
            );
            setSelected((prev) => {
              const next = new Set(prev);
              next.delete(uid);
              return next;
            });
            if (onImported && newId) onImported(newId);
          } else {
            const msg = res?.message || j?.message || `导入失败 (http ${r.status})`;
            setItems((prev) =>
              prev.map((it) =>
                it.uid === uid ? { ...it, importError: String(msg).slice(0, 120) } : it,
              ),
            );
          }
        } catch (e: any) {
          setItems((prev) =>
            prev.map((it) =>
              it.uid === uid ? { ...it, importError: String(e?.message || e).slice(0, 120) } : it,
            ),
          );
        }
        continue;
      }

      try {
        const r = await fetch("/api/extension/ingest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(
            overwriteId
              ? { candidate: target.parsed, mode: "update", candidateId: overwriteId }
              : { candidate: target.parsed, mode: "create" },
          ),
        });
        const j = await r.json().catch(() => null);
        if (r.ok && j?.ok) {
          const newId = j.id || overwriteId || "";
          setItems((prev) =>
            prev.map((it) =>
              it.uid === uid
                ? {
                    ...it,
                    imported: true,
                    importedId: newId,
                    updatedExisting: !!overwriteId,
                    importError: undefined,
                  }
                : it,
            ),
          );
          setSelected((prev) => {
            const next = new Set(prev);
            next.delete(uid);
            return next;
          });
          if (onImported && newId) onImported(newId);
        } else {
          setItems((prev) =>
            prev.map((it) =>
              it.uid === uid
                ? { ...it, importError: j?.message || `入库失败 (http ${r.status})` }
                : it,
            ),
          );
        }
      } catch (e: any) {
        setItems((prev) =>
          prev.map((it) =>
            it.uid === uid ? { ...it, importError: String(e?.message || e).slice(0, 120) } : it,
          ),
        );
      }
    }
    if (mounted.current) setBusy(false);
  };

  const toggle = (uid: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  /**
   * 补 / 改姓名。
   *
   * 为什么需要 (2026-12-11): 简历里没写姓名 (或模型抽错了) 时, 这一行就没法入库 ——
   * ingest 对空姓名直接 400 missing_name。以前顾问只能把这份文件退回单份录入重做一遍,
   * 一批 20 份就为一个人返工。现在在表格里直接改, 改完自动勾上。
   */
  const editName = (uid: string, raw: string) => {
    const name = raw.trim();
    setItems((prev) =>
      prev.map((it) =>
        it.uid === uid && it.parsed ? { ...it, parsed: { ...it.parsed, name } } : it,
      ),
    );
    const it = items.find((x) => x.uid === uid);
    if (!it) return;
    if (name) {
      // 补上姓名后自动勾上 (前提是这行没重复、没入库过)
      if (it.status === "done" && !it.dup?.isDuplicate && !it.imported) {
        setSelected((prev) => new Set(prev).add(uid));
      }
    } else if (selected.has(uid)) {
      // ⚠️ 姓名被清空 ⇒ 必须把勾去掉。
      //   否则这一行是"已勾但不可勾"(canPick 要求有姓名), 点「入库选中的 N 份」
      //   照样会把它发出去, ingest 返 400 missing_name。
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(uid);
        return next;
      });
    }
  };

  /** 清空整张表 (停掉所有计时器, 丢弃迟到响应) */
  const clearAll = () => {
    for (const t of Object.values(timers.current)) clearTimeout(t);
    timers.current = {};
    activeJobs.current.clear();
    orderRef.current = [];
    setItems([]);
    setSelected(new Set());
    setError(null);
    setBusy(false);
  };

  const total = items.length;
  const done = items.filter((i) => i.status === "done" || i.status === "error").length;
  /** 当前策略说明 (界面下拉展示) */
  const strategyDesc = (
    DUPLICATE_STRATEGY_OPTIONS.find((o) => o.value === strategy) || DUPLICATE_STRATEGY_OPTIONS[0]
  ).desc;
  /** 勾选的重复行 (覆盖更新) / 其余 (新建) */
  const overwriteSelected = items.filter(
    (it) => selected.has(it.uid) && it.dup?.isDuplicate && it.dup?.candidate?.id,
  ).length;
  const createSelected = selected.size - overwriteSelected;

  const onDropFiles = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files || []);
    upload(files);
  };

  if (!open) {
    // 2026-12-18: 「入口太隐蔽」→ 实心主按钮, 页面标题下方导入栏的第一位;
    // 收起态也接受把多份简历直接拖上来 (拖上即展开并上传)。
    return (
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { openPanel(); onDropFiles(e); }}
        style={{ marginBottom: inline ? 0 : 16 }}
      >
        <Button
          className="uim-bri-launcher"
          style={{
            border: dragOver ? "1.5px dashed var(--ds-on-accent)" : "1.5px solid var(--ds-accent)",
            background: dragOver ? "var(--ds-accent-hover)" : "var(--ds-accent)",
          }}
          onClick={openPanel}
        >
          <span className="uim-bri-launch-icon">⇉</span>
          <span className="uim-bri-launch-body">
            <span className="uim-bri-launch-title">批量导入简历</span>
            <span className="uim-bri-launch-sub">
              {items.length > 0
                ? `已添加 ${items.length} 份（点此查看/继续追加）`
                : dragOver
                  ? "松开即导入"
                  : "一次最多 20 份 · 可多选 · 也可分次追加 · 每次 ≤9MB"}
            </span>
          </span>
        </Button>
      </div>
    );
  }

  return (
    <div style={{ ...IMPORT_PANEL_STYLE, marginBottom: inline ? 0 : 16, width: inline ? "100%" : undefined }}>
      <div style={IMPORT_PANEL_HEAD_STYLE}>
        <h3 style={IMPORT_PANEL_TITLE_STYLE}>批量导入简历</h3>
        <div className="uim-bri-panel-actions">
          <Link href="/advisor/candidates/import" className="pg-btn-link">
            Excel 导入中心
          </Link>
          {items.length > 0 && (
            <Button variant="ghost" size="sm" style={IMPORT_PANEL_ACTION_STYLE} onClick={clearAll}>
              清空列表
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            style={IMPORT_PANEL_ACTION_STYLE}
            onClick={() => requestOpen(false)}
          >
            收起
          </Button>
        </div>
      </div>

      {/* 拖拽区 / 选文件: 与单份面板同一套样式 (蓝底虚线 + 下方「选文件」小按钮) */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDropFiles}
        style={{ ...IMPORT_DROPZONE_STYLE, ...(dragOver ? IMPORT_DROPZONE_ACTIVE_STYLE : null) }}
      >
        <div className="uim-bri-drop-text">
          把多份简历文件拖到这里，一次选多份，也可以分几次选/拖，都会并到下面同一张表。
        </div>
        <div className="uim-bri-drop-hint">
          支持 PDF / Word .docx / HTML / TXT / MD
        </div>
      </div>
      <div style={IMPORT_HELPER_ROW_STYLE}>
        <div style={IMPORT_HELPER_TEXT_STYLE}>{IMPORT_HELPER_COPY}</div>
        <label className="ds-btn ds-btn--default ds-btn--sm" style={IMPORT_FILE_BTN_STYLE}>
          选文件（可多选）
          <input
            type="file"
            multiple
            accept=".pdf,.docx,.html,.htm,.txt,.md"
            className="uim-bri-hidden-input"
            onChange={(e) => {
              const files = Array.from(e.target.files || []);
              e.target.value = "";
              upload(files);
            }}
          />
        </label>
      </div>
      {/* 2026-12-28 品聘借鉴: 重复简历处理策略 (默认跳过重复 / 替换且原简历存附件 / 重复存为附件) */}
      <div className="uim-bri-actions">
        <label className="uim-bri-footer-note" htmlFor="bri-dup-strategy">
          重复简历处理策略
        </label>
        <select
          id="bri-dup-strategy"
          className="ds-field__control pg-field-narrow"
          value={strategy}
          onChange={(e) => setStrategy(e.target.value as DuplicateStrategy)}
        >
          {DUPLICATE_STRATEGY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="uim-bri-footer-note">{strategyDesc}</span>
      </div>
      {/* 底部提示栏: 与单份面板的「快速解析+查重 / AI 增强」动作栏同高 (IMPORT_FOOTER_STYLE),
          切页签时整栏高度不跳 */}
      <div style={IMPORT_FOOTER_STYLE}>
        <span className="uim-bri-footer-note">
          选好文件后自动开始解析，解析完在下方表格逐行核对、勾选入库
        </span>
      </div>

      {error && (
        <div role="alert" className="uim-bri-err">{error}</div>
      )}

      {items.length > 0 && (
        <>
          <div className="uim-bri-progress">
            进度 {done} / {total}
            {done < total && " (处理中…)"}
            {uploading && " · 正在上传…"}
          </div>
          <div className="uim-bri-tablewrap">
            {/* 固定列宽 + 最小宽度: 桌面端六列一屏放得下, 手机端横向滚动而不是把列挤没。 (之前姓名输入框 width:100% 把整列撑开, 右侧「查重/状态」两列直接被挤出可视区) */}
            <table className="uim-bri-table">
              <thead>
                <tr className="uim-bri-thead-row">
                  <th className="uim-bri-th uim-bri-th--check"></th>
                  <th className="uim-bri-th uim-bri-th--file">文件</th>
                  <th className="uim-bri-th uim-bri-th--name">姓名</th>
                  <th className="uim-bri-th uim-bri-th--company">公司 / 职位</th>
                  <th className="uim-bri-th uim-bri-th--dup">查重</th>
                  <th className="uim-bri-th">状态</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const dup = it.dup?.isDuplicate;
                  const hasName = !!(it.parsed?.name || "").trim();
                  const dupId = dup ? it.dup?.candidate?.id : undefined;
                  // 没有姓名就不能入库 (ingest 会拒), 所以先让顾问补上。
                  // 2026-12-18 (维护者): 重复行也允许手动勾选 —— 勾上 = 用这份最新简历覆盖旧档案。
                  const canPick = it.status === "done" && !it.imported && hasName && (!dup || !!dupId);
                  return (
                    <tr key={it.uid} className="uim-bri-row">
                      <td className="uim-bri-td">
                        <input
                          type="checkbox"
                          checked={selected.has(it.uid)}
                          disabled={!canPick}
                          title={
                            dup
                              ? "勾选后会用这份最新简历覆盖旧档案（旧简历原文保留在历史里）"
                              : undefined
                          }
                          onChange={() => toggle(it.uid)}
                        />
                      </td>
                      <td className="uim-bri-td uim-bri-td--file" title={it.fileName}>
                        {it.fileName}
                      </td>
                      <td className="uim-bri-td uim-bri-td--name">
                        {it.status === "done" ? (
                          <input
                            value={it.parsed?.name || ""}
                            placeholder="补姓名"
                            onChange={(e) => editName(it.uid, e.target.value)}
                            className="uim-bri-nameinput"
                            style={{
                              // 固定宽度, 不要用 100% —— 之前姓名框把整列撑开,
                              // 右侧的「查重 / 状态」两列被挤出可视区, 手机端更是完全看不见。
                              border: `1px solid ${hasName ? "var(--ds-border)" : "var(--ds-warn-ink)"}`,
                            }}
                          />
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="uim-bri-td uim-bri-td--company">
                        {it.parsed?.currentCompany || "—"}
                        {it.parsed?.currentPosition ? ` · ${it.parsed.currentPosition}` : ""}
                      </td>
                      <td className="uim-bri-td uim-bri-td--dup">
                        {dup ? (
                          <>
                            <div
                              className="uim-bri-dup-text"
                              title={`重复 · ${it.dup?.candidate?.name || ""}${it.dup?.candidate?.currentCompany ? ` (${it.dup.candidate.currentCompany})` : ""}`}
                            >
                              重复 · {it.dup?.candidate?.name}
                              {it.dup?.candidate?.currentCompany ? ` (${it.dup.candidate.currentCompany})` : ""}
                            </div>
                            {it.status === "done" && !it.imported && dupId && (
                              <div className="uim-bri-dup-hint">
                                勾选 = 覆盖旧档案
                              </div>
                            )}
                          </>
                        ) : it.status === "done" ? (
                          <span className="uim-bri-ok">无重复</span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="uim-bri-td uim-bri-td--status">
                        {it.parsePath && it.status === "done" && (
                          <span className="uim-bri-pathbadge">
                            {it.parsePath === "regex" ? "正则快解析" : "AI 深度解析"}
                          </span>
                        )}
                        {it.imported ? (
                          <span className="uim-bri-ok">
                            {it.importAction === "replaced"
                              ? "已替换（旧简历存附件）"
                              : it.importAction === "attached"
                                ? "已存为附件"
                                : it.importAction === "skipped"
                                  ? "已跳过（重复）"
                                  : it.updatedExisting
                                    ? "已覆盖更新"
                                    : "已入库"}
                          </span>
                        ) : it.importError ? (
                          <span className="uim-bri-danger">{it.importError}</span>
                        ) : it.status === "error" ? (
                          <span className="uim-bri-danger">{it.error || "失败"}</span>
                        ) : it.status === "done" && !hasName ? (
                          <span className="uim-bri-warn">缺姓名 · 请补</span>
                        ) : (
                          STATUS_TEXT[it.status] || it.status
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="uim-bri-actions">
            <Button
              variant="primary"
              size="sm"
              disabled={busy || selected.size === 0}
              onClick={importSelected}
            >
              {busy
                ? "入库中…"
                : overwriteSelected === 0
                  ? `入库选中的 ${selected.size} 份`
                  : strategy === "replace"
                    ? createSelected === 0
                      ? `替换选中的 ${overwriteSelected} 份`
                      : `入库 ${createSelected} 份 · 替换 ${overwriteSelected} 份`
                    : strategy === "attach"
                      ? createSelected === 0
                        ? `存为附件 ${overwriteSelected} 份`
                        : `入库 ${createSelected} 份 · 存为附件 ${overwriteSelected} 份`
                      : createSelected === 0
                        ? `覆盖更新选中的 ${overwriteSelected} 份`
                        : `入库 ${createSelected} 份 · 覆盖更新 ${overwriteSelected} 份`}
            </Button>
            <span className="uim-bri-footer-note">
              {strategy === "skip"
                ? "查重命中的不会自动勾选：想用这份最新简历覆盖旧档案，手动勾上它即可（旧简历原文会存进历史）；没抽到姓名的也不勾，在表格的姓名格里补上就会自动勾上。"
                : strategy === "replace"
                  ? "勾选的重复简历将替换已有档案（原简历存为附件，旧简历原文也会存进历史）；没抽到姓名的在姓名格里补上即可勾选。"
                  : "勾选的重复简历不覆盖原档案，作为附件存到已有候选人下；没抽到姓名的在姓名格里补上即可勾选。"}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
