// AI Hunter · 新增客户 落地页 (顾问端)
// 维护者 12:19 反馈: "+ 新增客户" 按钮点击不跳转
// 修法: 加这个 page (表单) + POST /api/advisor/clients API
// 另加 6 财务字段: 开户行/账号/税号/财务电话/公司网址/财务邮箱
// 视觉: 设计系统 (PageHeader + Field + Banner)
//
// 2026-12-10: 加「组织画像」5 字段 (新建页没有 clientId, 所以没有 AI 建议按钮)
//   - 字段口径复用 @/lib/preference-schema (枚举/中文名与后端落库校验同源)
//   - 新建接口目前不接收 orgProfile, 所以提交走两步: POST 建档 → 用返回的 id 补一次
//     PATCH /api/advisor/clients/[id] 写组织画像; 后续后端支持后 POST 那份 body 里的
//     orgProfile 会直接生效, 两步写法也不用改

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Banner,
  Button,
  Card,
  CardBody,
  Field,
  PageHeader,
} from "@/components/ds";
import {
  ORG_PROFILE_OPTIONS,
  type OrgProfileField,
} from "@/lib/preference-schema";

type OrgProfileForm = Record<OrgProfileField, string>;

const EMPTY_ORG_PROFILE: OrgProfileForm = {
  orgStage: "",
  decisionStyle: "",
  reportingLine: "",
  incentiveStructure: "",
  cultureKeywords: "",
};

export default function NewClientPage() {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 财务字段折叠 (默认折叠, 进阶录入)
  const [financeOpen, setFinanceOpen] = useState(false);
  const [form, setForm] = useState({
    name: "",
    tag: "PS",
    industry: "",
    size: "",
    funding: "",
    keyContact: "",
    revenue: "",
    bankName: "",
    bankAccount: "",
    taxId: "",
    financePhone: "",
    financeEmail: "",
    website: "",
  });
  const [orgProfile, setOrgProfile] = useState<OrgProfileForm>(EMPTY_ORG_PROFILE);

  const orgOptions = (field: OrgProfileField): string[] => {
    const base = ORG_PROFILE_OPTIONS[field] ? [...(ORG_PROFILE_OPTIONS[field] as readonly string[])] : [];
    const cur = orgProfile[field];
    if (cur && !base.includes(cur)) base.push(cur);
    return base;
  };

  const hasOrgProfile = Object.values(orgProfile).some((v) => v.trim().length > 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) {
      setError("公司名必填");
      return;
    }
    setSaving(true);
    try {
      const r = await fetch("/api/advisor/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, orgProfile }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      // 组织画像: 新建接口暂不接收该字段, 建完档用返回的 id 补一次 PATCH
      const newId = j?.client?.id;
      if (newId && hasOrgProfile) {
        const p = await fetch(`/api/advisor/clients/${newId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orgProfile }),
        });
        if (!p.ok) {
          const pj = await p.json().catch(() => ({}));
          throw new Error(
            `客户已创建, 但组织画像保存失败: ${pj.message || `HTTP ${p.status}`} · 请到客户编辑页补填`,
          );
        }
      }
      router.push(`/advisor/clients`);
    } catch (e: any) {
      setError(e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="adv-page adv-page--tight">
      <PageHeader
        title="新增客户"
        description="录入公司基础信息 · 后续可在客户详情页完善"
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
            </div>

            {/* 2026-12-10: 组织画像 (客户侧, 5 字段 · 手填) */}
            <div className="adv-form__section">
              <div className="adv-grow">
                <div className="adv-strong">组织画像</div>
                <div className="adv-hint">
                  描述客户组织本身的特征 (不涉及个人属性), 用于判断候选人与组织是否合拍
                </div>
              </div>

              <div className="adv-form-grid adv-client-new-mt12">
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
            </div>

            {/* 6 财务字段折叠区 */}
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

            {error && <Banner tone="danger">{error}</Banner>}

            <div className="adv-row adv-row--end">
              <a href="/advisor/clients" className="ds-btn ds-btn--default ds-btn--md">
                取消
              </a>
              <Button type="submit" variant="primary" loading={saving}>
                创建客户
              </Button>
            </div>
          </CardBody>
        </Card>
      </form>
    </div>
  );
}
