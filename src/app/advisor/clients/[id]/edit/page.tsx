// AI Hunter · Advisor 客户编辑页 (顾问端)
// 维护者 13:30 反馈: /advisor/clients "AI 拓展结果 5 家下面的客户无法编辑"
// 改 2 个文件: src/app/api/advisor/clients/[id]/route.ts (PATCH) + 当前文件
// 另加 6 财务字段: 开户行/账号/税号/财务电话/公司网址/财务邮箱
// 跟 /advisor/clients/new 表单结构一致, prefill 现有值
// 视觉: 设计系统 (PageHeader + Field + Banner)
//
// 2026-12-10: 加「组织画像」一节 (5 字段)
//   - 字段口径直接复用后端纯函数层 @/lib/preference-schema (枚举/中文名与落库校验同源)
//   - AI 建议走 POST /api/advisor/clients/[id]/org-profile-suggest (只读不写),
//     顾问勾选采纳后只**填进表单控件**, 仍需自己点「保存」才落库
//   - 落库走 PATCH /api/advisor/clients/[id], orgProfile 嵌套在 body 里

"use client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import {
  Banner,
  Button,
  Card,
  CardBody,
  Field,
  PageHeader,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import {
  ORG_PROFILE_LABELS,
  ORG_PROFILE_OPTIONS,
  type OrgProfileField,
} from "@/lib/preference-schema";

interface ClientData {
  id: string;
  name: string;
  tag: string;
  industry: string | null;
  size: string | null;
  funding: string | null;
  keyContact: string | null;
  revenue: string | null;
  health: string;
  bankName: string | null;
  bankAccount: string | null;
  taxId: string | null;
  financePhone: string | null;
  website: string | null;
  financeEmail: string | null;
  orgStage: string | null;
  decisionStyle: string | null;
  reportingLine: string | null;
  incentiveStructure: string | null;
  cultureKeywords: string | null;
}

type OrgProfileForm = Record<OrgProfileField, string>;

const EMPTY_ORG_PROFILE: OrgProfileForm = {
  orgStage: "",
  decisionStyle: "",
  reportingLine: "",
  incentiveStructure: "",
  cultureKeywords: "",
};

/** AI 建议里低于这个值就标成「置信度偏低」, 让顾问多看一眼 */
const LOW_CONFIDENCE = 0.6;

interface OrgSuggestion {
  field: OrgProfileField;
  label: string;
  value: string | null;
  confidence: number;
  options?: readonly string[] | null;
  reason?: string | null;
}

const HEALTH_LABEL: Record<string, string> = {
  GOOD: "健康",
  WARN: "需关注",
  DEAD: "已失效",
};

export default function EditClientPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [client, setClient] = useState<ClientData | null>(null);
  // 财务字段折叠 (默认展开, 因为是编辑, 用户大概率要改)
  const [financeOpen, setFinanceOpen] = useState(true);
  const [form, setForm] = useState({
    name: "",
    tag: "PS",
    industry: "",
    size: "",
    funding: "",
    keyContact: "",
    revenue: "",
    health: "GOOD",
    bankName: "",
    bankAccount: "",
    taxId: "",
    financePhone: "",
    website: "",
    financeEmail: "",
  });
  // 组织画像 5 字段 (与表单其余字段分开存, 提交时组装成 orgProfile 嵌套对象)
  const [orgProfile, setOrgProfile] = useState<OrgProfileForm>(EMPTY_ORG_PROFILE);
  // 已落库的组织画像原值 (AI 建议面板用来提示"这个字段已有值, 采纳会覆盖")
  const [existingOrg, setExistingOrg] = useState<OrgProfileForm>(EMPTY_ORG_PROFILE);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestNotice, setSuggestNotice] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<OrgSuggestion[]>([]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});

  // 加载
  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const r = await fetch(`/api/advisor/clients/${id}`);
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.message || `HTTP ${r.status}`);
        }
        const j = await r.json();
        const c = j.client;
        setClient(c);
        setForm({
          name: c.name || "",
          tag: c.tag || "PS",
          industry: c.industry || "",
          size: c.size || "",
          funding: c.funding || "",
          keyContact: c.keyContact || "",
          revenue: c.revenue || "",
          health: c.health || "GOOD",
          bankName: c.bankName || "",
          bankAccount: c.bankAccount || "",
          taxId: c.taxId || "",
          financePhone: c.financePhone || "",
          website: c.website || "",
          financeEmail: c.financeEmail || "",
        });
        const loadedOrg: OrgProfileForm = {
          orgStage: c.orgStage || "",
          decisionStyle: c.decisionStyle || "",
          reportingLine: c.reportingLine || "",
          incentiveStructure: c.incentiveStructure || "",
          cultureKeywords: c.cultureKeywords || "",
        };
        setOrgProfile(loadedOrg);
        setExistingOrg(loadedOrg);
      } catch (e: any) {
        setError(e?.message || "加载失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

  // 拉 AI 建议 (只读端点, 不写库)
  const handleSuggest = async () => {
    setSuggestError(null);
    setSuggestNotice(null);
    setSuggestions([]);
    setPicked({});
    setSuggesting(true);
    try {
      const r = await fetch(`/api/advisor/clients/${id}/org-profile-suggest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
      const list: OrgSuggestion[] = Array.isArray(j.suggestions) ? j.suggestions : [];
      setSuggestions(list);
      if (j.existing) {
        setExistingOrg({
          orgStage: j.existing.orgStage || "",
          decisionStyle: j.existing.decisionStyle || "",
          reportingLine: j.existing.reportingLine || "",
          incentiveStructure: j.existing.incentiveStructure || "",
          cultureKeywords: j.existing.cultureKeywords || "",
        });
      }
      if (!list.length) {
        setSuggestNotice("没有可用的建议, 请手动填写组织画像");
      }
    } catch (e: any) {
      setSuggestError(e?.message || "AI 建议生成失败");
    } finally {
      setSuggesting(false);
    }
  };

  // 把勾选的建议填进表单控件 (不落库, 仍需点「保存」)
  const handleApplySuggestions = () => {
    const next = { ...orgProfile };
    let applied = 0;
    for (const s of suggestions) {
      if (!picked[s.field]) continue;
      if (!s.value) continue;
      next[s.field] = s.value;
      applied += 1;
    }
    if (!applied) {
      setSuggestNotice("请先勾选要采纳的建议");
      return;
    }
    setOrgProfile(next);
    setSuggestNotice(`已把 ${applied} 条建议填入表单, 确认无误后点「保存」提交`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) {
      setError("公司名必填");
      return;
    }
    setSaving(true);
    try {
      const r = await fetch(`/api/advisor/clients/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, orgProfile }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      router.push(`/advisor/clients`);
    } catch (e: any) {
      setError(e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm("确定置为失效吗? 历史项目保留, 但客户不再出现在列表。")) return;
    setDeleting(true);
    try {
      const r = await fetch(`/api/advisor/clients/${id}`, { method: "DELETE" });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || "删除失败");
      }
      router.push(`/advisor/clients`);
    } catch (e: any) {
      setError(e?.message || "删除失败");
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="adv-page adv-page--tight adv-note adv-mt-4">加载中...</div>
    );
  }

  // 组织画像下拉候选: 枚举 + 当前表单值 (库里若是枚举外的自由文本, 也能选回自己)
  const orgOptions = (field: OrgProfileField): string[] => {
    const base = ORG_PROFILE_OPTIONS[field] ? [...(ORG_PROFILE_OPTIONS[field] as readonly string[])] : [];
    const cur = orgProfile[field];
    if (cur && !base.includes(cur)) base.push(cur);
    return base;
  };

  if (!client) {
    return (
      <div className="adv-page adv-page--tight adv-mt-4">
        <Card>
          <CardBody>
            <div className="adv-note adv-mb-3">客户不存在或已被删除</div>
            <a href="/advisor/clients" className="ds-btn ds-btn--default ds-btn--md">
              返回我的客户
            </a>
          </CardBody>
        </Card>
      </div>
    );
  }

  return (
    <div className="adv-page adv-page--tight">
      <PageHeader
        title="编辑客户"
        description={`修改公司基础信息 · 健康度: ${HEALTH_LABEL[form.health] || form.health}`}
        breadcrumb={
          <a href="/advisor/clients" className="adv-link">
            ← 返回我的客户
          </a>
        }
      />

      <form onSubmit={handleSubmit}>
        <Card>
          <CardBody className="adv-form">
            <div className="adv-form-grid">
              <Field label={<>公司名<span className="adv-required">*</span></>}>
                <input
                  className="ds-field__control"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="例: 蚂蚁集团"
                  required
                />
              </Field>
              <Field label={<>客户标签<span className="adv-required">*</span></>}>
                <select
                  className="ds-field__control"
                  value={form.tag}
                  onChange={(e) => setForm({ ...form, tag: e.target.value })}
                >
                  <option value="KA">KA · 重点客户</option>
                  <option value="PS">PS · 持续合作</option>
                  <option value="PRO">PRO · 项目型</option>
                  <option value="MPC">MPC · 多方合作</option>
                </select>
              </Field>
              <Field label="行业">
                <input
                  className="ds-field__control"
                  value={form.industry}
                  onChange={(e) => setForm({ ...form, industry: e.target.value })}
                  placeholder="例: 互联网 / 金融 / 制造"
                />
              </Field>
              <Field label="规模">
                <input
                  className="ds-field__control"
                  value={form.size}
                  onChange={(e) => setForm({ ...form, size: e.target.value })}
                  placeholder="例: 500-2000"
                />
              </Field>
              <Field label="融资阶段">
                <input
                  className="ds-field__control"
                  value={form.funding}
                  onChange={(e) => setForm({ ...form, funding: e.target.value })}
                  placeholder="例: 战略投资 / Pre-IPO"
                />
              </Field>
              <Field label="关键决策人">
                <input
                  className="ds-field__control"
                  value={form.keyContact}
                  onChange={(e) => setForm({ ...form, keyContact: e.target.value })}
                  placeholder="例: 张 HRD"
                />
              </Field>
              <Field label="年营收" full>
                <input
                  className="ds-field__control"
                  value={form.revenue}
                  onChange={(e) => setForm({ ...form, revenue: e.target.value })}
                  placeholder="例: ¥10亿 (可选)"
                />
              </Field>
              <Field label="健康度" full>
                <select
                  className="ds-field__control"
                  value={form.health}
                  onChange={(e) => setForm({ ...form, health: e.target.value })}
                >
                  <option value="GOOD">健康</option>
                  <option value="WARN">需关注</option>
                  <option value="DEAD">已失效</option>
                </select>
              </Field>
            </div>

            {/* 6 财务字段折叠区 (编辑页默认展开, 方便用户改) */}
            <div className="adv-form__section">
              <div
                className="adv-form__toggle"
                onClick={() => setFinanceOpen(!financeOpen)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") setFinanceOpen(!financeOpen);
                }}
                aria-expanded={financeOpen}
              >
                <span aria-hidden="true">{financeOpen ? "▼" : "▶"}</span>
                财务字段 (选填) · 用于自动开票
              </div>
              {financeOpen && (
                <div className="adv-form__panel">
                  <div className="adv-form-grid">
                    <Field label="开户行" full>
                      <input
                        className="ds-field__control"
                        value={form.bankName}
                        onChange={(e) => setForm({ ...form, bankName: e.target.value })}
                        placeholder="例: 招商银行上海徐汇支行"
                      />
                    </Field>
                    <Field label="开户账号" full>
                      <input
                        className="ds-field__control"
                        value={form.bankAccount}
                        onChange={(e) => setForm({ ...form, bankAccount: e.target.value })}
                        placeholder="例: 1219 1234 5678 9012"
                      />
                    </Field>
                    <Field label="税号 (统一社会信用代码)" full>
                      <input
                        className="ds-field__control"
                        value={form.taxId}
                        onChange={(e) => setForm({ ...form, taxId: e.target.value })}
                        placeholder="18 位"
                      />
                    </Field>
                    <Field label="财务联系电话">
                      <input
                        className="ds-field__control"
                        value={form.financePhone}
                        onChange={(e) => setForm({ ...form, financePhone: e.target.value })}
                        placeholder="例: 021-12345678"
                      />
                    </Field>
                    <Field label="财务邮箱">
                      <input
                        className="ds-field__control"
                        value={form.financeEmail}
                        onChange={(e) => setForm({ ...form, financeEmail: e.target.value })}
                        placeholder="例: finance@antgroup.com"
                      />
                    </Field>
                    <Field label="公司网址" full>
                      <input
                        className="ds-field__control"
                        value={form.website}
                        onChange={(e) => setForm({ ...form, website: e.target.value })}
                        placeholder="例: https://antgroup.com"
                      />
                    </Field>
                  </div>
                </div>
              )}
            </div>

            {/* 2026-12-10: 组织画像 (客户侧, 5 字段)
                AI 建议只是草稿 —— 采纳后填进下面的控件, 要点「保存」才落库。 */}
            <div className="adv-form__section">
              <div className="adv-row adv-row--between">
                <div className="adv-grow">
                  <div className="adv-strong">组织画像</div>
                  <div className="adv-hint">
                    描述客户组织本身的特征 (不涉及个人属性), 用于判断候选人与组织是否合拍
                  </div>
                </div>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  icon={<Icon name="sparkles" size={14} />}
                  loading={suggesting}
                  disabled={saving}
                  onClick={handleSuggest}
                >
                  AI 建议
                </Button>
              </div>

              <div className="adv-form-grid adv-client-edit-mt12">
                <Field label="组织阶段">
                  <select
                    className="ds-field__control"
                    value={orgProfile.orgStage}
                    onChange={(e) => setOrgProfile({ ...orgProfile, orgStage: e.target.value })}
                  >
                    <option value="">未填写</option>
                    {orgOptions("orgStage").map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="决策方式">
                  <select
                    className="ds-field__control"
                    value={orgProfile.decisionStyle}
                    onChange={(e) => setOrgProfile({ ...orgProfile, decisionStyle: e.target.value })}
                  >
                    <option value="">未填写</option>
                    {orgOptions("decisionStyle").map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="汇报层级">
                  <select
                    className="ds-field__control"
                    value={orgProfile.reportingLine}
                    onChange={(e) => setOrgProfile({ ...orgProfile, reportingLine: e.target.value })}
                  >
                    <option value="">未填写</option>
                    {orgOptions("reportingLine").map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="激励结构">
                  <select
                    className="ds-field__control"
                    value={orgProfile.incentiveStructure}
                    onChange={(e) =>
                      setOrgProfile({ ...orgProfile, incentiveStructure: e.target.value })
                    }
                  >
                    <option value="">未填写</option>
                    {orgOptions("incentiveStructure").map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="文化关键词" full hint="逗号分隔, 最多 8 个">
                  <input
                    className="ds-field__control"
                    value={orgProfile.cultureKeywords}
                    onChange={(e) => setOrgProfile({ ...orgProfile, cultureKeywords: e.target.value })}
                    placeholder="例: 结果导向, 高密度协作, 允许试错"
                  />
                </Field>
              </div>

              {suggestError && (
                <div className="adv-client-edit-mt12">
                  <Banner tone="danger">{suggestError}</Banner>
                </div>
              )}
              {suggestNotice && (
                <div className="adv-client-edit-mt12">
                  <Banner tone="info">{suggestNotice}</Banner>
                </div>
              )}

              {suggestions.length > 0 && (
                <div className="adv-form__panel adv-client-edit-mt12">
                  <div className="adv-form__toggle adv-client-edit-static-toggle">
                    AI 建议 · 勾选要采纳的项
                  </div>
                  {suggestions.map((s) => {
                    const low = s.confidence < LOW_CONFIDENCE;
                    const has = Boolean(existingOrg[s.field]);
                    return (
                      <label
                        key={s.field}
                        className="pg-check adv-client-edit-check"
                      >
                        <input
                          type="checkbox"
                          className="pg-check__input"
                          checked={Boolean(picked[s.field])}
                          onChange={(e) =>
                            setPicked({ ...picked, [s.field]: e.target.checked })
                          }
                        />
                        <span className="adv-grow">
                          <span className="adv-row">
                            <span className="adv-strong">{s.label || ORG_PROFILE_LABELS[s.field]}</span>
                            <Tag tone={low ? "warn" : "accent"} size="sm">
                              置信度 {(s.confidence * 100).toFixed(0)}%
                            </Tag>
                            {low && <span className="adv-hint">把握不大, 建议核对后再采纳</span>}
                            {has && (
                              <span className="adv-hint">
                                当前值「{existingOrg[s.field]}」· 采纳会覆盖
                              </span>
                            )}
                          </span>
                          <span className="adv-strong adv-client-edit-block-mt2">
                            {s.value || "—"}
                          </span>
                          {s.reason && (
                            <span className="adv-note adv-client-edit-block">
                              {s.reason}
                            </span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                  <div className="adv-row adv-row--end adv-client-edit-mt12">
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      onClick={() => {
                        setSuggestions([]);
                        setPicked({});
                        setSuggestNotice(null);
                      }}
                    >
                      关闭建议
                    </Button>
                    <Button type="button" variant="primary" size="sm" onClick={handleApplySuggestions}>
                      采纳所选
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {error && <Banner tone="danger">{error}</Banner>}

            <div className="adv-row adv-row--between">
              <Button
                type="button"
                variant="danger"
                onClick={handleDelete}
                loading={deleting}
                disabled={saving}
              >
                置为失效
              </Button>
              <div className="adv-row">
                <a href="/advisor/clients" className="ds-btn ds-btn--default ds-btn--md">
                  取消
                </a>
                <Button type="submit" variant="primary" loading={saving}>
                  保存
                </Button>
              </div>
            </div>
          </CardBody>
        </Card>
      </form>
    </div>
  );
}
