// AI Hunter · /settings/report-templates
// 上传公司现用的 Word 推荐报告模板, 解析占位符与章节, 导出时自动套用版式。
// 视觉: 设计系统 v2 (PageHeader + Card + Field + Button + Banner + Tag + EmptyState)

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import Link from "next/link";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

/** 与服务端上限保持一致 */
const MAX_FILE_BYTES = 3 * 1024 * 1024;

interface PlaceholderInfo {
  token: string;
  desc: string;
}

const PLACEHOLDERS: PlaceholderInfo[] = [
  { token: "{{candidate_name}}", desc: "候选人姓名" },
  { token: "{{client_name}}", desc: "客户名称" },
  { token: "{{job_title}}", desc: "岗位名称" },
  { token: "{{report_title}}", desc: "报告标题" },
  { token: "{{date}}", desc: "报告日期" },
  { token: "{{overall_score}}", desc: "综合评分" },
  { token: "{{match_score}}", desc: "匹配度评分" },
  { token: "{{recommendation}}", desc: "推荐结论代码" },
  { token: "{{recommendation_label}}", desc: "推荐结论中文名" },
  { token: "{{confidence}}", desc: "置信度" },
  { token: "{{strengths}}", desc: "候选人优势" },
  { token: "{{concerns}}", desc: "需关注的问题" },
  { token: "{{key_points}}", desc: "核心要点" },
  { token: "{{self_evaluation}}", desc: "候选人自我评价" },
  { token: "{{basic_info}}", desc: "基本信息" },
  { token: "{{education}}", desc: "教育经历" },
  { token: "{{salary_current}}", desc: "当前薪资" },
  { token: "{{salary_expected}}", desc: "期望薪资" },
  { token: "{{work_experience}}", desc: "工作经历" },
  { token: "{{projects}}", desc: "项目经历" },
  { token: "{{ai_recommendation}}", desc: "AI 综合推荐意见" },
];

interface TemplateSection {
  heading: string;
  bodyTemplate?: string;
}

interface ReportTemplate {
  id: string;
  name: string;
  description?: string | null;
  filenamePattern?: string | null;
  fields?: {
    key: string;
    label: string;
    order?: number;
    kind?: string;
    hint?: string;
    slotId?: string;
  }[];
  contentSections?: TemplateSection[];
  placeholders?: string[];
  createdAt: string;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const data = await res.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function errorMessageOf(
  res: Response,
  body: Record<string, unknown> | null,
  fallback: string,
): string {
  const message = body?.message ?? body?.error;
  if (typeof message === "string" && message.trim()) return message;
  return `${fallback} (HTTP ${res.status})`;
}

function formatDate(value: string): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", { hour12: false });
}

/** 读取 .docx 为纯 base64 (去掉 data URL 前缀) */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取文件失败，请重试"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(new Error("读取文件失败，请重试"));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

export default function ReportTemplatesPage() {
  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetch("/api/report-templates", { credentials: "same-origin" });
      const j = await readJson(r);
      if (!r.ok || !j?.ok) {
        throw new Error(errorMessageOf(r, j, "加载模板失败"));
      }
      const list = Array.isArray(j.templates) ? (j.templates as ReportTemplate[]) : [];
      setTemplates(list);
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : "加载模板失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const onFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setFormError(null);
    setNotice(null);
    const picked = e.target.files?.[0] || null;
    if (!picked) {
      setFile(null);
      return;
    }
    if (!/\.docx$/i.test(picked.name)) {
      setFile(null);
      e.target.value = "";
      setFormError("仅支持 .docx 格式的 Word 模板");
      return;
    }
    if (picked.size > MAX_FILE_BYTES) {
      setFile(null);
      e.target.value = "";
      setFormError("文件不能超过 3MB");
      return;
    }
    setFile(picked);
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);
    setNotice(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("请填写模板名称");
      return;
    }
    if (!file) {
      setFormError("请选择 .docx 模板文件");
      return;
    }
    if (!/\.docx$/i.test(file.name)) {
      setFormError("仅支持 .docx 格式的 Word 模板");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setFormError("文件不能超过 3MB");
      return;
    }

    setSubmitting(true);
    try {
      const docxBase64 = await fileToBase64(file);
      const r = await fetch("/api/report-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name: trimmedName,
          description: description.trim() || undefined,
          docxBase64,
          parse: true,
        }),
      });
      const j = await readJson(r);
      if (!r.ok || !j?.ok) {
        throw new Error(errorMessageOf(r, j, "上传失败"));
      }
      // 仅在成功后清空表单; 失败时保留 name / description / 已选文件方便重试
      setName("");
      setDescription("");
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setNotice("模板已上传并解析完成");
      await load();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : "上传失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  const onArchive = async (tpl: ReportTemplate) => {
    if (!confirm(`确定归档模板「${tpl.name}」？归档后导出将不再使用该模板。`)) return;
    setLoadError(null);
    setArchivingId(tpl.id);
    try {
      const r = await fetch(`/api/report-templates/${encodeURIComponent(tpl.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const j = await readJson(r);
      if (!r.ok || !j?.ok) {
        throw new Error(errorMessageOf(r, j, "归档失败"));
      }
      await load();
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : "归档失败");
    } finally {
      setArchivingId(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="报告模板"
        description="上传公司现用的 Word 推荐报告模板，导出时自动套用版式并替换占位符"
        breadcrumb={
          <span className="st-crumb">
            <Link href="/settings">设置</Link>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">报告模板</span>
          </span>
        }
      />

      <Card className="st-mt-4">
        <CardHeader
          title="可用占位符"
          description="在 Word 模板里需要占位符的位置写 {{xxx}}，导出时会替换成该报告内容"
        />
        <CardBody>
          <div className="st-sub st-mb-4">
            也支持中文标签空位模板：在需要填入内容的位置写 [ xxx ]（例如 推荐企业：[ xxx ]、姓 名：[ xxx ]），上传时自动识别空位，导出时按报告内容自动填充。
          </div>
          <div className="st-rows">
            {PLACEHOLDERS.map((p) => (
              <div className="st-row" key={p.token}>
                <span className="st-row__label">
                  <code className="st-mono">{p.token}</code>
                </span>
                <span className="st-row__value st-sub">{p.desc}</span>
              </div>
            ))}
          </div>
        </CardBody>
      </Card>

      <Card className="st-mt-4">
        <CardHeader
          title="上传新模板"
          description="上传 .docx 文件后，系统会抽取文本并识别 {{xxx}} 占位符或 [ xxx ] 标签空位；{{xxx}} 模板会解析字段与章节，约需 30-60 秒"
        />
        <CardBody>
          <form onSubmit={onSubmit} className="st-stack st-stack--tight">
            <Input
              label={
                <>
                  模板名称<span className="ds-field__req" aria-hidden="true">*</span>
                </>
              }
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：公司标准推荐报告"
              maxLength={80}
              disabled={submitting}
            />

            <Input
              label={
                <>
                  说明<span className="ds-field__aside">选填</span>
                </>
              }
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例如：适用于中高端岗位的标准版式"
              maxLength={200}
              disabled={submitting}
            />

            <Field
              label="Word 模板文件"
              required
              hint="仅支持 .docx 格式，文件大小不超过 3MB"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".docx"
                className="ds-field__control"
                onChange={onFileChange}
                disabled={submitting}
              />
            </Field>

            {formError && (
              <Banner tone="danger" icon={<Icon name="x-circle" size={16} />}>
                {formError}
              </Banner>
            )}

            {submitting && (
              <Banner tone="info" icon={<Icon name="sync" size={16} />}>
                解析中，约需 30-60 秒…请勿关闭页面
              </Banner>
            )}

            {notice && (
              <Banner tone="ok" icon={<Icon name="check-circle" size={16} />}>
                {notice}
              </Banner>
            )}

            <div className="st-quick-row">
              <Button
                type="submit"
                variant="primary"
                disabled={submitting || !name.trim() || !file}
              >
                {submitting ? "解析中，约需 30-60 秒…" : "上传并解析"}
              </Button>
            </div>
          </form>
        </CardBody>
      </Card>

      <Card className="st-mt-4">
        <CardHeader
          title="已上传模板"
          description="导出推荐报告 Word 时会优先套用已上传的模板；归档后不再使用"
          extra={
            <Button variant="ghost" size="sm" onClick={load} disabled={loading || submitting}>
              刷新
            </Button>
          }
        />
        <CardBody>
          {loadError && (
            <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="st-mb-4">
              {loadError}
            </Banner>
          )}

          {loading ? (
            <div className="st-sub">加载中...</div>
          ) : templates.length === 0 ? (
            <EmptyState
              icon={<Icon name="file" size={24} />}
              title="暂无报告模板"
              description="在上方上传公司现用的 Word 推荐报告模板（.docx），导出时会自动套用版式并替换占位符。"
            />
          ) : (
            <div className="st-stack">
              {templates.map((tpl) => {
                const placeholders = Array.isArray(tpl.placeholders) ? tpl.placeholders : [];
                const labelSlotFields = (Array.isArray(tpl.fields) ? tpl.fields : []).filter(
                  (f) => f && f.kind === "label_slot",
                );
                const labelSlotCount = labelSlotFields.length;
                const labelSlotLabels: string[] = [];
                for (const f of labelSlotFields) {
                  const label = typeof f.label === "string" ? f.label.trim() : "";
                  if (label && !labelSlotLabels.includes(label)) labelSlotLabels.push(label);
                }
                const sections = Array.isArray(tpl.contentSections)
                  ? tpl.contentSections.filter((s) => s && s.heading)
                  : [];
                return (
                  <div className="st-card" key={tpl.id}>
                    <div className="st-stack st-stack--tight">
                      <div className="st-quick-row">
                        <b>{tpl.name}</b>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onArchive(tpl)}
                          disabled={archivingId === tpl.id}
                        >
                          {archivingId === tpl.id ? "归档中..." : "归档"}
                        </Button>
                      </div>

                      <div className="st-sub">
                        {tpl.description ? `${tpl.description} · ` : ""}
                        创建于 {formatDate(tpl.createdAt)}
                      </div>

                      <div>
                        <div className="st-sub">占位符</div>
                        {placeholders.length === 0 && labelSlotCount === 0 ? (
                          <div className="st-sub">未检测到占位符，导出将回退标准版式</div>
                        ) : placeholders.length === 0 ? (
                          <div className="st-sub">
                            标签空位模板：检测到 {labelSlotCount} 个 [ xxx ] 空位，导出时按报告内容自动填充
                          </div>
                        ) : (
                          <div className="st-quick-row">
                            {placeholders.map((ph) => {
                              const label = ph.startsWith("{{") ? ph : `{{${ph}}}`;
                              return (
                                <Tag key={label} tone="neutral" size="sm">
                                  {label}
                                </Tag>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {labelSlotCount > 0 && (
                        <div>
                          <div className="st-sub">标签空位（{labelSlotCount} 个）</div>
                          <div className="st-quick-row">
                            {labelSlotLabels.slice(0, 8).map((label, idx) => (
                              <Tag key={`${label}-${idx}`} tone="accent" size="sm">
                                {label}
                              </Tag>
                            ))}
                            {labelSlotLabels.length > 8 && (
                              <span className="st-sub">等共 {labelSlotLabels.length} 类</span>
                            )}
                          </div>
                        </div>
                      )}

                      {sections.length > 0 && (
                        <div>
                          <div className="st-sub">解析出的章节</div>
                          <div className="st-quick-row">
                            {sections.slice(0, 5).map((sec, idx) => (
                              <Tag key={`${sec.heading}-${idx}`} tone="accent" size="sm">
                                {sec.heading}
                              </Tag>
                            ))}
                            {sections.length > 5 && (
                              <span className="st-sub">等共 {sections.length} 节</span>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
