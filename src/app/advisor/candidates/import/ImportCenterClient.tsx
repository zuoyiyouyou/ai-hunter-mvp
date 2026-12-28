"use client";

// AI Hunter · Excel 导入中心 · 客户端上传/预览/提交组件 (2026-12-28 品聘借鉴 · 第 7 项)
//
// 流程:
//   1) 选 CSV / TSV 文件 → FileReader 读取文本 → parseTable 解析 (处理带引号/逗号转义/换行)
//   2) 表头按品聘 30 字段精确匹配 + 常见别名匹配 (如「所在城市」→ 城市)
//   3) 预览前 10 行数据 + 字段映射命中/未命中清单
//   4) 选择重复简历处理策略 (跳过 / 替换且原简历存附件 / 重复存为附件)
//   5) 确认后 POST JSON 数组到 /api/candidates/import → 展示成功/跳过/替换/附件/失败数与明细 (限 50 条)

import { useRef, useState } from "react";
import Link from "next/link";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  Select,
  StatTile,
  Tag,
} from "@/components/ds";
import {
  DEFAULT_DUPLICATE_STRATEGY,
  DUPLICATE_STRATEGY_OPTIONS,
  IMPORT_FIELDS,
  parseTable,
  tableToCandidates,
  type DuplicateStrategy,
  type TableToCandidatesResult,
} from "@/lib/csv-parse";

interface ImportResultItem {
  index: number;
  name: string;
  action: "created" | "skipped" | "replaced" | "attached" | "failed";
  candidateId?: string;
  duplicateOf?: string;
  matchFields?: string[];
  message?: string;
}

interface ImportResponse {
  ok: boolean;
  strategy?: string;
  created: number;
  skipped: number;
  replaced: number;
  attached: number;
  failed: number;
  results: ImportResultItem[];
  message?: string;
  error?: string;
}

const ACTION_META: Record<string, { label: string; tone: "ok" | "neutral" | "accent" | "info" | "danger" }> = {
  created: { label: "新建成功", tone: "ok" },
  skipped: { label: "已跳过（重复）", tone: "neutral" },
  replaced: { label: "已替换（旧简历存附件）", tone: "accent" },
  attached: { label: "已存为附件", tone: "info" },
  failed: { label: "失败", tone: "danger" },
};

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const PREVIEW_LIMIT = 10;
const RESULT_DETAIL_LIMIT = 50;

export function ImportCenterClient() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<TableToCandidatesResult | null>(null);
  const [strategy, setStrategy] = useState<DuplicateStrategy>(DEFAULT_DUPLICATE_STRATEGY);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ImportResponse | null>(null);

  const currentStrategy = DUPLICATE_STRATEGY_OPTIONS.find((o) => o.value === strategy) || DUPLICATE_STRATEGY_OPTIONS[0];

  const handleFile = (file: File) => {
    setError(null);
    setResult(null);
    const ext = (file.name.toLowerCase().split(".").pop() || "").trim();
    if (ext === "xlsx" || ext === "xls") {
      setError("暂不支持 Excel 二进制文件（.xls / .xlsx），请在 Excel / WPS 中另存为 CSV 或 TSV 后再上传。");
      setParsed(null);
      return;
    }
    if (!["csv", "tsv", "txt"].includes(ext)) {
      setError(`不支持的文件格式 .${ext}，请上传 CSV 或 TSV 文件。`);
      setParsed(null);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(`文件太大（${(file.size / 1024 / 1024).toFixed(1)}MB），限制 ${MAX_FILE_BYTES / 1024 / 1024}MB。`);
      setParsed(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || "");
        const table = parseTable(text);
        if (!table.length || table[0].length === 0) {
          setError("文件内容为空，或没有可识别的表头。");
          setParsed(null);
          return;
        }
        const mapped = tableToCandidates(table);
        setFileName(file.name);
        setParsed(mapped);
        if (mapped.rows.length === 0) {
          setError("表头已识别，但没有可导入的数据行。");
        }
      } catch (e: any) {
        setError(String(e?.message || e).slice(0, 160));
        setParsed(null);
      }
    };
    reader.onerror = () => {
      setError("读取文件失败，请重试。");
      setParsed(null);
    };
    reader.readAsText(file, "UTF-8");
  };

  const submit = async () => {
    if (!parsed || parsed.rows.length === 0) return;
    if (!parsed.hasNameColumn) {
      setError("表头里没有命中「姓名」列（可写：姓名 / 候选人姓名 / 名字），无法导入。");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/candidates/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          dedupStrategy: strategy,
          source: "ColdCall",
          candidates: parsed.rows.map((r) => r.values),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setError(data?.message || data?.error || `导入失败（http ${res.status}）`);
        return;
      }
      setResult(data as ImportResponse);
    } catch (e: any) {
      setError(String(e?.message || e).slice(0, 160));
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setFileName("");
    setParsed(null);
    setError(null);
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const previewCols = parsed
    ? parsed.columns.filter((c) => c.fieldKey && !c.ignored)
    : [];
  const matchedCount = parsed?.matchedKeys.length || 0;
  const matchedIds = new Set(parsed?.matchedKeys || []);
  const missingFields = IMPORT_FIELDS.filter((f) => !matchedIds.has(f.key));

  return (
    <>
      <Card>
        <CardHeader
          title="上传 CSV / TSV 文件"
          description="支持 Excel 另存为 CSV / TSV（暂不支持 .xls / .xlsx 二进制文件）；第一行须为表头。"
        />
        <CardBody>
          <div className="pg-row">
            <label className="ds-btn ds-btn--primary ds-btn--md">
              选择 CSV / TSV 文件
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.tsv,.txt"
                className="uim-bri-hidden-input"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFile(f);
                }}
              />
            </label>
            {fileName && <span className="pg-muted">已选择：{fileName}</span>}
            {parsed && (
              <Button variant="ghost" size="sm" onClick={reset}>
                重新选择
              </Button>
            )}
          </div>

          <div className="pg-mt-3">
            <Select
              label="重复简历处理策略"
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as DuplicateStrategy)}
              options={DUPLICATE_STRATEGY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              hint={currentStrategy.desc}
            />
          </div>

          {error && (
            <Banner tone="danger" title="无法继续" className="pg-mt-3">
              {error}
            </Banner>
          )}
        </CardBody>
      </Card>

      {parsed && (
        <Card>
          <CardHeader
            title="字段映射与预览"
            description={`解析到 ${parsed.totalRows} 行数据，命中 ${matchedCount} / 30 个字段，预览前 ${PREVIEW_LIMIT} 行。`}
            extra={
              <Button
                variant="primary"
                disabled={submitting || parsed.rows.length === 0 || !parsed.hasNameColumn}
                onClick={submit}
              >
                {submitting ? "导入中..." : `确认导入 ${parsed.rows.length} 行`}
              </Button>
            }
          />
          <CardBody>
            <div className="pg-mb-3">
              <div className="pg-muted pg-mb-2">已命中的表头列（原始列 → 字段）：</div>
              <div className="pg-chip-row">
                {previewCols.map((c) => (
                  <Tag key={c.index} tone={c.fieldKey === "name" ? "accent" : "ok"} size="sm">
                    {c.header} → {c.fieldLabel}
                  </Tag>
                ))}
                {previewCols.length === 0 && <span className="pg-muted">没有任何列命中字段。</span>}
              </div>
            </div>

            {parsed.unmatchedHeaders.length > 0 && (
              <div className="pg-mb-3">
                <div className="pg-muted pg-mb-2">未命中字段、会被忽略的列：</div>
                <div className="pg-chip-row">
                  {parsed.unmatchedHeaders.map((h, i) => (
                    <Tag key={`u-${i}`} tone="warn" size="sm">
                      {h}
                    </Tag>
                  ))}
                </div>
              </div>
            )}

            {missingFields.length > 0 && (
              <div className="pg-mb-3">
                <div className="pg-muted pg-mb-2">文件里没有出现的字段（未填不影响导入）：</div>
                <div className="pg-chip-row">
                  {missingFields.map((f) => (
                    <Tag key={f.key} tone="neutral" size="sm">
                      {f.label}
                    </Tag>
                  ))}
                </div>
              </div>
            )}

            {!parsed.hasNameColumn && (
              <Banner tone="warn" title="缺少「姓名」列" className="pg-mb-3">
                表头里必须有一列能匹配到「姓名」（别名：候选人姓名 / 名字 / name）。
              </Banner>
            )}

            {previewCols.length > 0 && parsed.rows.length > 0 ? (
              <DataTable
                flush
                minWidth={880}
                head={
                  <>
                    <th>行号</th>
                    {previewCols.map((c) => (
                      <th key={c.fieldKey as string}>{c.fieldLabel}</th>
                    ))}
                  </>
                }
                footer={`共 ${parsed.totalRows} 行，仅预览前 ${Math.min(PREVIEW_LIMIT, parsed.rows.length)} 行`}
              >
                {parsed.rows.slice(0, PREVIEW_LIMIT).map((row) => (
                  <tr key={row.rowNumber}>
                    <td data-label="行号">{row.rowNumber}</td>
                    {previewCols.map((c) => (
                      <td key={c.fieldKey as string} data-label={c.fieldLabel || ""}>
                        {row.values[c.fieldKey as string] || "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </DataTable>
            ) : (
              <EmptyState
                title="没有可预览的数据行"
                description="请检查文件第一行是否为表头，且至少有一列命中 30 个字段之一。"
              />
            )}
          </CardBody>
        </Card>
      )}

      {result && (
        <Card>
          <CardHeader
            title="导入结果"
            description={`策略：${DUPLICATE_STRATEGY_OPTIONS.find((o) => o.value === result.strategy)?.label || result.strategy || strategy}`}
            extra={
              <Link href="/advisor/candidates" className="ds-btn ds-btn--default ds-btn--md">
                返回候选人列表
              </Link>
            }
          />
          <CardBody>
            <div className="pg-form-grid">
              <StatTile label="新建成功" value={result.created} tone="ok" />
              <StatTile label="已跳过（重复）" value={result.skipped} />
              <StatTile label="已替换（旧简历存附件）" value={result.replaced} tone="info" />
              <StatTile label="已存为附件" value={result.attached} tone="info" />
              <StatTile label="失败" value={result.failed} tone="danger" />
            </div>

            {result.results.length > 0 && (
              <div className="pg-mt-4">
                <DataTable
                  flush
                  minWidth={720}
                  head={
                    <>
                      <th>#</th>
                      <th>姓名</th>
                      <th>结果</th>
                      <th>说明</th>
                      <th>候选人</th>
                    </>
                  }
                  footer={`明细最多显示前 ${RESULT_DETAIL_LIMIT} 条，共 ${result.results.length} 条`}
                >
                  {result.results.slice(0, RESULT_DETAIL_LIMIT).map((it) => {
                    const meta = ACTION_META[it.action] || { label: it.action, tone: "neutral" as const };
                    const note =
                      it.action === "skipped"
                        ? it.matchFields?.length
                          ? `重复命中：${it.matchFields.join("、")}`
                          : it.message || "重复"
                        : it.action === "failed"
                          ? it.message || "导入失败"
                          : it.matchFields?.length
                            ? `重复命中：${it.matchFields.join("、")}`
                            : it.message || "—";
                    return (
                      <tr key={`${it.index}-${it.name}`}>
                        <td data-label="#">{it.index + 1}</td>
                        <td data-label="姓名">{it.name || "—"}</td>
                        <td data-label="结果">
                          <Tag tone={meta.tone} size="sm">
                            {meta.label}
                          </Tag>
                        </td>
                        <td data-label="说明">{note}</td>
                        <td data-label="候选人">
                          {it.candidateId ? (
                            <Link href={`/advisor/candidates/${it.candidateId}`} className="pg-btn-link">
                              查看
                            </Link>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </DataTable>
              </div>
            )}
          </CardBody>
        </Card>
      )}
    </>
  );
}
