// AI Hunter · OKR 录入页 (顾问端)
// 维护者 14:02 反馈: "OKR 逻辑是顾问录入, 上级可以编辑下级的 OKR"
// 维护者 14:08 反馈: "维度也去重后加入图片上的 10 个" → 拓源 3 + 池子 2 + 转化 3 + 业绩 2
//
// 结构: 1 OKR = 1 季度 1 大 O + N 个 KR (默认从 10 模板全选, 顾问可去勾 + 改目标值)
// 视觉: 设计系统 (PageHeader + Field + DataTable)

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { OKR_TEMPLATES, getTemplatesByCategory, buildKrsFromTemplateIds } from "@/lib/okr-templates";
import {
  Banner,
  Button,
  Card,
  CardBody,
  DataTable,
  Field,
  PageHeader,
} from "@/components/ds";

interface KrState {
  selected: boolean;
  templateId: string;
  title: string;
  unit: string;
  target: number;
  direction: "up" | "down";
  category: string;
}

const DEFAULT_QUARTER = "Q3 2026";

export default function NewOkrPage() {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [objective, setObjective] = useState("");
  const [quarter, setQuarter] = useState(DEFAULT_QUARTER);
  const [status, setStatus] = useState<"active" | "draft">("active");

  // 10 模板默认全选, 顾问可去勾 + 改目标值
  const [krs, setKrs] = useState<KrState[]>(
    OKR_TEMPLATES.map((t) => ({
      selected: true,
      templateId: t.id,
      title: t.title,
      unit: t.unit,
      target: t.defaultTarget,
      direction: t.direction,
      category: t.category,
    })),
  );

  const byCategory = getTemplatesByCategory();

  const toggleKr = (idx: number) => {
    setKrs((prev) => prev.map((k, i) => (i === idx ? { ...k, selected: !k.selected } : k)));
  };

  const updateTarget = (idx: number, val: string) => {
    const n = Number(val);
    if (isNaN(n) || n < 0) return;
    setKrs((prev) => prev.map((k, i) => (i === idx ? { ...k, target: n } : k)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!objective.trim()) {
      setError("目标 (Objective) 必填");
      return;
    }
    const selectedKrs = krs.filter((k) => k.selected);
    if (selectedKrs.length === 0) {
      setError("至少勾选 1 个 KR");
      return;
    }

    setSaving(true);
    try {
      // 用 buildKrsFromTemplateIds 计算权重 (平均)
      const selectedIds = selectedKrs.map((k) => k.templateId);
      const built = buildKrsFromTemplateIds(selectedIds);
      // 覆盖 target 为顾问填的
      const finalKrs = built.map((b) => {
        const userKr = selectedKrs.find((k) => k.templateId === b.templateId);
        return userKr ? { ...b, target: userKr.target } : b;
      });

      const r = await fetch("/api/advisor/okr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          objective: objective.trim(),
          period: "quarterly",
          quarter,
          status,
          keyResults: finalKrs,
        }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      router.push("/advisor/okr");
    } catch (e: any) {
      setError(e?.message || "保存失败");
      setSaving(false);
    }
  };

  return (
    <div className="adv-page adv-page--tight">
      <PageHeader
        title="录入 OKR"
        description="10 维度模板 · 勾选并调整目标值 · 上级可编辑下级 OKR"
        breadcrumb={
          <a href="/advisor/okr" className="adv-link">
            ← 返回我的 OKR
          </a>
        }
      />

      <form onSubmit={handleSubmit}>
        <Card className="adv-form">
          <CardBody className="adv-form">
            {/* 顶部: Objective + 季度 + 状态 */}
            <div className="adv-form-grid">
              <Field label={<>目标 (Objective)<span className="adv-required">*</span></>} full>
                <input
                  className="ds-field__control"
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder="例: Q3 完成 5 单, 营收 ¥280K, 维护 30+ 活跃人才池"
                  required
                />
              </Field>
              <Field label="季度">
                <select className="ds-field__control" value={quarter} onChange={(e) => setQuarter(e.target.value)}>
                  <option value="Q3 2026">Q3 2026 (7-9 月)</option>
                  <option value="Q4 2026">Q4 2026 (10-12 月)</option>
                  <option value="Q1 2027">Q1 2027 (1-3 月)</option>
                </select>
              </Field>
              <Field label="状态">
                <select className="ds-field__control" value={status} onChange={(e) => setStatus(e.target.value as any)}>
                  <option value="active">立即生效</option>
                  <option value="draft">存草稿, 后续发布</option>
                </select>
              </Field>
            </div>

            {/* 10 KR 模板, 按 category 分组 */}
            <div className="adv-form__section">
              <div className="adv-strong adv-mb-3">
                KR 关键结果 · 默认 10 维度全选, 可取消勾选并调整目标值
              </div>

              <div className="adv-stack adv-stack--tight">
                {Object.entries(byCategory).map(([cat, items]) => (
                  <div key={cat}>
                    <div className="adv-sub adv-mb-2">{cat} ({items.length} 个)</div>
                    <DataTable
                      flush
                      minWidth={620}
                      head={
                        <>
                          <th className="adv-okr-new-col-48">勾选</th>
                          <th>维度</th>
                          <th className="adv-okr-new-col-80">单位</th>
                          <th className="adv-okr-new-col-120">目标值</th>
                          <th>说明</th>
                        </>
                      }
                    >
                      {items.map((t) => {
                        const idx = krs.findIndex((k) => k.templateId === t.id);
                        const k = krs[idx];
                        return (
                          <tr key={t.id}>
                            <td data-label="勾选">
                              <input
                                type="checkbox"
                                checked={k.selected}
                                onChange={() => toggleKr(idx)}
                                aria-label={`选择 ${t.title}`}
                              />
                            </td>
                            <td data-label="维度">
                              <span className="adv-cell-name">{t.title}</span>
                            </td>
                            <td data-label="单位">{t.unit}</td>
                            <td data-label="目标值">
                              <input
                                type="number"
                                className="ds-field__control"
                                value={k.target}
                                onChange={(e) => updateTarget(idx, e.target.value)}
                                disabled={!k.selected}
                                min={0}
                              />
                            </td>
                            <td data-label="说明">
                              <span className="adv-sub">{t.description}</span>
                            </td>
                          </tr>
                        );
                      })}
                    </DataTable>
                  </div>
                ))}
              </div>
            </div>

            {error && <Banner tone="danger">{error}</Banner>}

            <div className="adv-row adv-row--end">
              <a href="/advisor/okr" className="ds-btn ds-btn--default ds-btn--md">
                取消
              </a>
              <Button type="submit" variant="primary" loading={saving}>
                创建 OKR
              </Button>
            </div>
          </CardBody>
        </Card>
      </form>
    </div>
  );
}
