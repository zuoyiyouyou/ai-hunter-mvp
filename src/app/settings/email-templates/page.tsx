// AI Hunter · 推荐模板分类页面
//
// /settings/email-templates
//   - 列表 (按场景 + 行业 分类)
//   - 创建 / 编辑 / 软删
//   - 使用计数 (usageCount) 排序
//
// 视觉: 设计系统 v2 (PageHeader + DataTable + Toolbar + Card + Banner)

"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Select,
  Tag,
  Toolbar,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

const CATEGORIES = [
  { value: "all", label: "全部" },
  { value: "first_contact", label: "初次接触" },
  { value: "interview_invite", label: "面试邀请" },
  { value: "offer", label: "Offer" },
  { value: "onboarding", label: "入职" },
  { value: "reject", label: "拒信" },
  { value: "thanks", label: "感谢" },
  { value: "followup", label: "跟进" },
] as const;

const INDUSTRIES = [
  { value: "", label: "通用" },
  { value: "internet", label: "互联网" },
  { value: "finance", label: "金融" },
  { value: "consumer", label: "消费" },
  { value: "manufacturing", label: "制造" },
  { value: "medical", label: "医疗" },
  { value: "other", label: "其他" },
] as const;

interface Template {
  id: string;
  name: string;
  subject: string;
  body: string;
  category: string;
  industry: string | null;
  tags: string[];
  usageCount: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

interface UserSession { id: string; role: string; name: string; }

export default function EmailTemplatesPage() {
  const router = useRouter();
  const [session, setSession] = useState<UserSession | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [editing, setEditing] = useState<null | "new" | Template>(null);
  const [saving, setSaving] = useState(false);

  const isReadOnly = session ? !["advisor", "leader", "boss", "admin"].includes(session.role) : true;

  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((s) => {
        if (!s?.id) {
          router.push("/login?from=" + encodeURIComponent("/settings/email-templates"));
          return;
        }
        setSession(s);
      });
  }, [router]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const url = activeCategory === "all"
        ? "/api/settings/email-templates"
        : `/api/settings/email-templates?category=${activeCategory}`;
      const r = await fetch(url, { credentials: "same-origin" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "load_failed");
      setTemplates(j.templates || []);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  }, [activeCategory]);

  useEffect(() => { if (session) load(); }, [session, load]);

  const onSave = async (data: {
    name: string; subject: string; body: string;
    category: string; industry: string; tags: string[];
  }) => {
    setSaving(true);
    try {
      const url = editing === "new" || !editing || typeof editing === "string"
        ? "/api/settings/email-templates"
        : `/api/settings/email-templates/${(editing as Template).id}`;
      const method = editing === "new" || !editing || typeof editing === "string" ? "POST" : "PUT";
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        credentials: "same-origin",
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "save_failed");
      setEditing(null);
      await load();
    } catch (e: any) {
      alert("保存失败: " + (e?.message || "unknown"));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async (id: string) => {
    if (!confirm("确定软删此模板?")) return;
    try {
      const r = await fetch(`/api/settings/email-templates/${id}`, {
        method: "DELETE", credentials: "same-origin",
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "delete_failed");
      await load();
    } catch (e: any) {
      alert("删除失败: " + (e?.message || "unknown"));
    }
  };

  return (
    <div>
      <PageHeader
        title="邮件模板"
        description="推荐模板按场景与行业分类"
        breadcrumb={
          <span className="st-crumb">
            <a href="/settings">设置</a>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">邮件模板</span>
          </span>
        }
        actions={
          !isReadOnly ? (
            <Button variant="primary" onClick={() => setEditing("new")} disabled={loading}>
              + 新建模板
            </Button>
          ) : null
        }
      />

      {isReadOnly && (
        <Banner tone="info" icon={<Icon name="alert" size={16} />} className="st-mb-4">
          当前角色「{labelOf(ROLE_LABEL, session?.role ?? "")}」只读, 顾问及以上可创建/编辑模板
        </Banner>
      )}

      <Toolbar
        left={
          <div className="st-chip-row st-et-cat-row">
            {CATEGORIES.map((c) => (
              <button
                key={c.value}
                type="button"
                onClick={() => setActiveCategory(c.value)}
                aria-pressed={activeCategory === c.value}
                className={`st-chip${activeCategory === c.value ? " is-active" : ""}`}
              >
                {c.label}
              </button>
            ))}
          </div>
        }
      />

      {error && (
        <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="st-mt-4">
          加载失败: {error}
        </Banner>
      )}

      <Card className="st-mt-4" padded={false}>
        <CardBody>
          <p className="st-sub st-sub--flush-top">
            按场景 (初次接触 / 面试邀请 / Offer / 入职 / 拒信) + 行业 (互联网 / 金融 / 消费 / 制造 / 医疗) 分类。
            LLM 推荐 + 手动使用都会增加 usageCount, 排在前面的模板更热门。
            生成的邮件草稿统一带品牌页眉: 左宜右有 · AI Hunter · 智能猎头系统。
          </p>

          {loading ? (
            <div className="st-sub st-et-loading">加载中...</div>
          ) : templates.length === 0 ? (
            <EmptyState
              title="暂无模板"
              description={
                activeCategory === "all"
                  ? "还没有任何模板, 点「新建模板」开始"
                  : `「${CATEGORIES.find(c => c.value === activeCategory)?.label}」分类下没模板`
              }
            />
          ) : (
            <DataTable
              flush
              minWidth={960}
              head={
                <>
                  <th>名称</th>
                  <th>场景</th>
                  <th>行业</th>
                  <th>主题</th>
                  <th>使用</th>
                  <th>状态</th>
                  {!isReadOnly && <th>操作</th>}
                </>
              }
              footer={`共 ${templates.length} 个模板`}
            >
              {templates.map((t) => (
                <tr key={t.id}>
                  <td data-label="名称">
                    <b>{t.name}</b>
                    {t.tags.length > 0 && (
                      <div className="st-sub st-et-tags">
                        {t.tags.slice(0, 3).map((tag) => (
                          <Tag key={tag} tone="neutral" size="sm">{tag}</Tag>
                        ))}
                      </div>
                    )}
                  </td>
                  <td data-label="场景">
                    <Tag tone="accent" size="sm">
                      {CATEGORIES.find(c => c.value === t.category)?.label || t.category}
                    </Tag>
                  </td>
                  <td data-label="行业">
                    <span className="st-sub">
                      {INDUSTRIES.find(i => i.value === (t.industry || ""))?.label || "通用"}
                    </span>
                  </td>
                  <td data-label="主题" title={t.subject}>
                    <span className="st-sub">{t.subject}</span>
                  </td>
                  <td data-label="使用">{t.usageCount}</td>
                  <td data-label="状态">
                    <Tag tone={t.isActive ? "ok" : "neutral"} size="sm">
                      {t.isActive ? "启用" : "禁用"}
                    </Tag>
                  </td>
                  {!isReadOnly && (
                    <td data-label="操作">
                      <div className="st-quick-row">
                        <Button variant="ghost" size="sm" onClick={() => setEditing(t)}>
                          编辑
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => onDelete(t.id)}>
                          删除
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </DataTable>
          )}
        </CardBody>
      </Card>

      {/* 编辑 modal */}
      {editing !== null && (
        <EditModal
          template={typeof editing === "object" && editing !== null ? (editing as Template) : null}
          saving={saving}
          onSave={onSave}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function EditModal({ template, saving, onSave, onClose }: {
  template: Template | null;
  saving: boolean;
  onSave: (data: any) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(template?.name || "");
  const [subject, setSubject] = useState(template?.subject || "");
  const [body, setBody] = useState(template?.body || "");
  const [category, setCategory] = useState(template?.category || "first_contact");
  const [industry, setIndustry] = useState(template?.industry || "");
  const [tagsText, setTagsText] = useState((template?.tags || []).join(", "));

  return (
    <div className="st-modal" onClick={onClose}>
      <div className="st-modal__panel" onClick={(e) => e.stopPropagation()}>
        <h3 className="st-modal__title">
          {template ? "编辑模板" : "新建模板"}
        </h3>

        <div className="st-stack st-stack--tight">
          <Input
            label="模板名"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="P7 架构师 - 初次接触"
          />

          <div className="st-grid-2">
            <Select
              label="场景"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              options={CATEGORIES.filter((c) => c.value !== "all").map((c) => ({
                value: c.value,
                label: c.label,
              }))}
            />
            <Select
              label="行业"
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              options={INDUSTRIES.map((i) => ({ value: i.value, label: i.label }))}
            />
          </div>

          <Input
            label="主题"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="{{candidateName}} 您好, {{company}} 招聘 {{position}}..."
          />

          <Field label="正文" hint="邮件页眉: 左宜右有 · AI Hunter · 智能猎头系统 (生成草稿时自动加在正文开头)">
            <textarea
              className="ds-field__control st-et-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={"{{candidateName}} 您好,\n\n我是 {{consultantName}}...\n\n支持占位符: {{candidateName}} {{company}} {{position}} {{consultantName}} {{date}}"}
            />
          </Field>

          <Input
            label="标签 (逗号分隔)"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="P7, 架构师, BAT"
          />
        </div>

        <div className="st-modal__actions">
          <Button variant="default" onClick={onClose} disabled={saving}>取消</Button>
          <Button
            variant="primary"
            disabled={saving || !name || !subject || !body}
            loading={saving}
            onClick={() => onSave({
              name, subject, body, category,
              industry: industry || null,
              tags: tagsText.split(",").map((t) => t.trim()).filter(Boolean),
            })}
          >
            {saving ? "保存中..." : "保存"}
          </Button>
        </div>
      </div>
    </div>
  );
}
