"use client";

// AI Hunter · 推荐报告在线编辑面板 (2026-12-15)
//
// 页面对 canEdit 做判断 (报告创建者或 admin/boss/leader), 通过才挂本组件。
// 组件自带「编辑报告」按钮, 展开后内联编辑 7 段内容, 不走弹窗。
// 提交契约: PATCH /api/fcg-recommend/[id], body { sections: FcgSections },
// 成功响应 { ok: true, report }, 失败响应 { ok: false, error, message }。
//
// 表单内多行文本按「每行一条」录入, 提交时 split 成数组并过滤空白行。

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, CardBody, Field, Input, Select } from "@/components/ds";
import type { FcgSections, FcgRecommendation } from "@/lib/fcg-recommend";

export type ReportEditPanelProps = {
  reportId: string;
  initialSections: FcgSections;
  initialTitle?: string;
  onSaved?: () => void;
};

type BasicDraft = {
  name: string;
  gender: string;
  age: string;
  education: string;
  workYears: string;
  major: string;
  school: string;
  location: string;
};

type EducationDraft = {
  period: string;
  school: string;
  major: string;
  degree: string;
};

type WorkDraft = {
  period: string;
  company: string;
  position: string;
  reportTo: string;
  subordinates: string;
  responsibilities: string;
  achievements: string;
  reason: string;
};

type ProjectDraft = {
  name: string;
  period: string;
  role: string;
  description: string;
};

type RecDraft = {
  overallScore: string;
  matchScore: string;
  recommendation: string;
  confidence: string;
  strengths: string;
  concerns: string;
  keyPoints: string;
};

type Draft = {
  basicInfo: BasicDraft;
  selfEvaluation: string;
  education: EducationDraft[];
  salary: { current: string; expected: string };
  workExperience: WorkDraft[];
  projects: ProjectDraft[];
  aiRecommendation: RecDraft;
};

const REC_OPTIONS = [
  { value: "strong_recommend", label: "强烈推荐" },
  { value: "recommend", label: "推荐" },
  { value: "cautious", label: "谨慎考虑" },
  { value: "not_recommend", label: "不推荐" },
];
const REC_VALUES = REC_OPTIONS.map((o) => o.value);

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const numStr = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : "";
const linesText = (arr: unknown): string =>
  Array.isArray(arr) ? arr.map((x) => str(x)).join("\n") : "";
const splitLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
const optionalNumber = (text: string): number | undefined => {
  const t = text.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};
const numberOrZero = (text: string): number => optionalNumber(text) ?? 0;

function toDraft(sections: FcgSections): Draft {
  const b: any = sections.basicInfo || {};
  const r: any = sections.aiRecommendation || {};
  return {
    basicInfo: {
      name: str(b.name),
      gender: str(b.gender),
      age: numStr(b.age),
      education: str(b.education),
      workYears: numStr(b.workYears),
      major: str(b.major),
      school: str(b.school),
      location: str(b.location),
    },
    selfEvaluation: str(sections.selfEvaluation),
    education: (sections.education || []).map((e: any) => ({
      period: str(e?.period),
      school: str(e?.school),
      major: str(e?.major),
      degree: str(e?.degree),
    })),
    salary: {
      current: str(sections.salary?.current),
      expected: str(sections.salary?.expected),
    },
    workExperience: (sections.workExperience || []).map((w: any) => ({
      period: str(w?.period),
      company: str(w?.company),
      position: str(w?.position),
      reportTo: str(w?.reportTo),
      subordinates: str(w?.subordinates),
      responsibilities: linesText(w?.responsibilities),
      achievements: linesText(w?.achievements),
      reason: str(w?.reason),
    })),
    projects: (sections.projects || []).map((p: any) => ({
      name: str(p?.name),
      period: str(p?.period),
      role: str(p?.role),
      description: str(p?.description),
    })),
    aiRecommendation: {
      overallScore: numStr(r.overallScore),
      matchScore: numStr(r.matchScore),
      recommendation: REC_VALUES.includes(r.recommendation)
        ? str(r.recommendation)
        : "recommend",
      confidence: numStr(r.confidence),
      strengths: linesText(r.strengths),
      concerns: linesText(r.concerns),
      keyPoints: linesText(r.keyPoints),
    },
  };
}

function buildSections(draft: Draft): FcgSections {
  const recommendation = (
    REC_VALUES.includes(draft.aiRecommendation.recommendation)
      ? draft.aiRecommendation.recommendation
      : "recommend"
  ) as FcgRecommendation;

  return {
    basicInfo: {
      name: draft.basicInfo.name.trim(),
      gender: draft.basicInfo.gender.trim() || undefined,
      age: optionalNumber(draft.basicInfo.age),
      education: draft.basicInfo.education.trim() || undefined,
      workYears: optionalNumber(draft.basicInfo.workYears),
      major: draft.basicInfo.major.trim() || undefined,
      school: draft.basicInfo.school.trim() || undefined,
      location: draft.basicInfo.location.trim() || undefined,
    },
    selfEvaluation: draft.selfEvaluation,
    education: draft.education.map((e) => ({
      period: e.period.trim(),
      school: e.school.trim(),
      major: e.major.trim(),
      degree: e.degree.trim(),
    })),
    salary: {
      current: draft.salary.current.trim(),
      expected: draft.salary.expected.trim(),
    },
    workExperience: draft.workExperience.map((w) => ({
      period: w.period.trim(),
      company: w.company.trim(),
      position: w.position.trim(),
      reportTo: w.reportTo.trim() || undefined,
      subordinates: w.subordinates.trim() || undefined,
      responsibilities: splitLines(w.responsibilities),
      achievements: splitLines(w.achievements),
      reason: w.reason.trim() || undefined,
    })),
    projects: draft.projects.map((p) => ({
      name: p.name.trim(),
      period: p.period.trim(),
      role: p.role.trim(),
      description: p.description.trim(),
    })),
    aiRecommendation: {
      overallScore: numberOrZero(draft.aiRecommendation.overallScore),
      matchScore: optionalNumber(draft.aiRecommendation.matchScore),
      recommendation,
      confidence: numberOrZero(draft.aiRecommendation.confidence),
      strengths: splitLines(draft.aiRecommendation.strengths),
      concerns: splitLines(draft.aiRecommendation.concerns),
      keyPoints: splitLines(draft.aiRecommendation.keyPoints),
    },
  };
}

const GRID_STYLE = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
  gap: "var(--ds-s3)",
} as const;

const BLOCK_STYLE = {
  padding: "var(--ds-s3)",
  background: "var(--ds-surface-2)",
  borderRadius: "var(--ds-r-md)",
  marginBottom: "var(--ds-s2)",
} as const;

const SECTION_TITLE_STYLE = {
  fontWeight: 600,
  fontSize: "var(--ds-fs-4)",
  color: "var(--ds-text-1)",
  marginBottom: "var(--ds-s2)",
} as const;

export function ReportEditPanel({
  reportId,
  initialSections,
  initialTitle,
  onSaved,
}: ReportEditPanelProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => toDraft(initialSections));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const setBasic = (key: keyof BasicDraft, value: string) =>
    setDraft((d) => ({ ...d, basicInfo: { ...d.basicInfo, [key]: value } }));
  const setRec = (key: keyof RecDraft, value: string) =>
    setDraft((d) => ({
      ...d,
      aiRecommendation: { ...d.aiRecommendation, [key]: value },
    }));
  const setSalary = (key: "current" | "expected", value: string) =>
    setDraft((d) => ({ ...d, salary: { ...d.salary, [key]: value } }));
  const setEdu = (index: number, key: keyof EducationDraft, value: string) =>
    setDraft((d) => ({
      ...d,
      education: d.education.map((e, i) =>
        i === index ? { ...e, [key]: value } : e,
      ),
    }));
  const setWork = (index: number, key: keyof WorkDraft, value: string) =>
    setDraft((d) => ({
      ...d,
      workExperience: d.workExperience.map((w, i) =>
        i === index ? { ...w, [key]: value } : w,
      ),
    }));
  const setProject = (index: number, key: keyof ProjectDraft, value: string) =>
    setDraft((d) => ({
      ...d,
      projects: d.projects.map((p, i) =>
        i === index ? { ...p, [key]: value } : p,
      ),
    }));

  const addEducation = () =>
    setDraft((d) => ({
      ...d,
      education: [
        ...d.education,
        { period: "", school: "", major: "", degree: "" },
      ],
    }));
  const removeEducation = (index: number) =>
    setDraft((d) => ({
      ...d,
      education: d.education.filter((_, i) => i !== index),
    }));

  const addWork = () =>
    setDraft((d) => ({
      ...d,
      workExperience: [
        ...d.workExperience,
        {
          period: "",
          company: "",
          position: "",
          reportTo: "",
          subordinates: "",
          responsibilities: "",
          achievements: "",
          reason: "",
        },
      ],
    }));
  const removeWork = (index: number) =>
    setDraft((d) => ({
      ...d,
      workExperience: d.workExperience.filter((_, i) => i !== index),
    }));

  const addProject = () =>
    setDraft((d) => ({
      ...d,
      projects: [
        ...d.projects,
        { name: "", period: "", role: "", description: "" },
      ],
    }));
  const removeProject = (index: number) =>
    setDraft((d) => ({
      ...d,
      projects: d.projects.filter((_, i) => i !== index),
    }));

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch(
        `/api/fcg-recommend/${encodeURIComponent(reportId)}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sections: buildSections(draft) }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setError(data?.message || data?.error || `保存失败 (HTTP ${res.status})`);
        return;
      }
      setSaved(true);
      onSaved?.();
      router.refresh();
    } catch (e: any) {
      setError(e?.message || "保存失败，请检查网络后重试");
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <Card>
        <CardBody>
          <div className="uim-rep-row">
            <div className="uim-rep-head">
              <div className="uim-rep-title">
                报告内容
              </div>
              <div className="uim-rep-sub">
                可在线修改 7 段报告内容，保存后重新导出即可生效
              </div>
            </div>
            <Button
              variant="default"
              size="md"
              onClick={() => {
                setSaved(false);
                setError(null);
                setOpen(true);
              }}
              aria-label={`编辑报告：${initialTitle || "当前报告"}`}
            >
              编辑报告
            </Button>
          </div>
        </CardBody>
      </Card>
    );
  }

  return (
    <Card>
      <CardBody>
        <div className="uim-rep-row">
          <div className="uim-rep-head">
            <div className="uim-rep-title">
              编辑报告
            </div>
            <div className="uim-rep-sub">
              {initialTitle || reportId}
            </div>
          </div>
          <Button
            variant="default"
            size="sm"
            onClick={() => setOpen(false)}
            disabled={saving}
          >
            收起
          </Button>
        </div>

        <div className="ai-stack uim-rep-stack">
          {/* 一、基本信息 */}
          <div>
            <div style={SECTION_TITLE_STYLE}>一、基本信息</div>
            <div style={GRID_STYLE}>
              <Input
                label="姓名"
                value={draft.basicInfo.name}
                onChange={(e) => setBasic("name", e.target.value)}
              />
              <Input
                label="性别"
                value={draft.basicInfo.gender}
                onChange={(e) => setBasic("gender", e.target.value)}
              />
              <Input
                label="年龄"
                type="number"
                value={draft.basicInfo.age}
                onChange={(e) => setBasic("age", e.target.value)}
              />
              <Input
                label="最高学历"
                value={draft.basicInfo.education}
                onChange={(e) => setBasic("education", e.target.value)}
              />
              <Input
                label="工作年限"
                type="number"
                value={draft.basicInfo.workYears}
                onChange={(e) => setBasic("workYears", e.target.value)}
              />
              <Input
                label="专业"
                value={draft.basicInfo.major}
                onChange={(e) => setBasic("major", e.target.value)}
              />
              <Input
                label="毕业院校"
                value={draft.basicInfo.school}
                onChange={(e) => setBasic("school", e.target.value)}
              />
              <Input
                label="目前所在地"
                value={draft.basicInfo.location}
                onChange={(e) => setBasic("location", e.target.value)}
              />
            </div>
          </div>

          {/* 二、自我评价 */}
          <div>
            <div style={SECTION_TITLE_STYLE}>二、自我评价</div>
            <Field label="自我评价">
              <textarea
                className="ds-field__control"
                rows={5}
                value={draft.selfEvaluation}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, selfEvaluation: e.target.value }))
                }
              />
            </Field>
          </div>

          {/* 三、教育背景 */}
          <div>
            <div style={SECTION_TITLE_STYLE}>三、教育背景</div>
            {draft.education.map((e, i) => (
              <div key={i} style={BLOCK_STYLE}>
                <div style={GRID_STYLE}>
                  <Input
                    label="时间"
                    value={e.period}
                    onChange={(ev) => setEdu(i, "period", ev.target.value)}
                  />
                  <Input
                    label="学校"
                    value={e.school}
                    onChange={(ev) => setEdu(i, "school", ev.target.value)}
                  />
                  <Input
                    label="专业"
                    value={e.major}
                    onChange={(ev) => setEdu(i, "major", ev.target.value)}
                  />
                  <Input
                    label="学位"
                    value={e.degree}
                    onChange={(ev) => setEdu(i, "degree", ev.target.value)}
                  />
                </div>
                <div className="uim-rep-mt-s2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeEducation(i)}
                  >
                    删除这段教育背景
                  </Button>
                </div>
              </div>
            ))}
            <Button variant="default" size="sm" onClick={addEducation}>
              新增教育背景
            </Button>
          </div>

          {/* 四、薪资状况 */}
          <div>
            <div style={SECTION_TITLE_STYLE}>四、薪资状况</div>
            <div style={GRID_STYLE}>
              <Input
                label="目前薪资"
                value={draft.salary.current}
                onChange={(e) => setSalary("current", e.target.value)}
              />
              <Input
                label="期望薪资"
                value={draft.salary.expected}
                onChange={(e) => setSalary("expected", e.target.value)}
              />
            </div>
          </div>

          {/* 五、工作经历 */}
          <div>
            <div style={SECTION_TITLE_STYLE}>五、工作经历</div>
            {draft.workExperience.map((w, i) => (
              <div key={i} style={BLOCK_STYLE}>
                <div style={GRID_STYLE}>
                  <Input
                    label="时间"
                    value={w.period}
                    onChange={(e) => setWork(i, "period", e.target.value)}
                  />
                  <Input
                    label="公司"
                    value={w.company}
                    onChange={(e) => setWork(i, "company", e.target.value)}
                  />
                  <Input
                    label="职位"
                    value={w.position}
                    onChange={(e) => setWork(i, "position", e.target.value)}
                  />
                  <Input
                    label="汇报对象"
                    value={w.reportTo}
                    onChange={(e) => setWork(i, "reportTo", e.target.value)}
                  />
                  <Input
                    label="下属"
                    value={w.subordinates}
                    onChange={(e) => setWork(i, "subordinates", e.target.value)}
                  />
                  <Input
                    label="离职原因"
                    value={w.reason}
                    onChange={(e) => setWork(i, "reason", e.target.value)}
                  />
                </div>
                <div className="uim-rep-mt-s3">
                  <Field label="主要职责" hint="每行一条">
                    <textarea
                      className="ds-field__control"
                      rows={5}
                      value={w.responsibilities}
                      onChange={(e) =>
                        setWork(i, "responsibilities", e.target.value)
                      }
                    />
                  </Field>
                </div>
                <div className="uim-rep-mt-s3">
                  <Field label="核心业绩" hint="每行一条">
                    <textarea
                      className="ds-field__control"
                      rows={4}
                      value={w.achievements}
                      onChange={(e) =>
                        setWork(i, "achievements", e.target.value)
                      }
                    />
                  </Field>
                </div>
                <div className="uim-rep-mt-s2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeWork(i)}
                  >
                    删除这段工作经历
                  </Button>
                </div>
              </div>
            ))}
            <Button variant="default" size="sm" onClick={addWork}>
              新增工作经历
            </Button>
          </div>

          {/* 六、主要项目 */}
          <div>
            <div style={SECTION_TITLE_STYLE}>六、主要项目</div>
            {draft.projects.map((p, i) => (
              <div key={i} style={BLOCK_STYLE}>
                <div style={GRID_STYLE}>
                  <Input
                    label="项目名称"
                    value={p.name}
                    onChange={(e) => setProject(i, "name", e.target.value)}
                  />
                  <Input
                    label="时间"
                    value={p.period}
                    onChange={(e) => setProject(i, "period", e.target.value)}
                  />
                  <Input
                    label="角色"
                    value={p.role}
                    onChange={(e) => setProject(i, "role", e.target.value)}
                  />
                </div>
                <div className="uim-rep-mt-s3">
                  <Field label="项目描述">
                    <textarea
                      className="ds-field__control"
                      rows={3}
                      value={p.description}
                      onChange={(e) =>
                        setProject(i, "description", e.target.value)
                      }
                    />
                  </Field>
                </div>
                <div className="uim-rep-mt-s2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeProject(i)}
                  >
                    删除这个项目
                  </Button>
                </div>
              </div>
            ))}
            <Button variant="default" size="sm" onClick={addProject}>
              新增项目
            </Button>
          </div>

          {/* 七、AI 推荐评估 */}
          <div>
            <div style={SECTION_TITLE_STYLE}>七、AI 推荐评估</div>
            <div style={GRID_STYLE}>
              <Input
                label="综合评分"
                type="number"
                hint="0-100"
                value={draft.aiRecommendation.overallScore}
                onChange={(e) => setRec("overallScore", e.target.value)}
              />
              <Input
                label="匹配度"
                type="number"
                hint="0-100，可留空"
                value={draft.aiRecommendation.matchScore}
                onChange={(e) => setRec("matchScore", e.target.value)}
              />
              <Select
                label="推荐结论"
                options={REC_OPTIONS}
                value={draft.aiRecommendation.recommendation}
                onChange={(e) => setRec("recommendation", e.target.value)}
              />
              <Input
                label="AI 置信度"
                type="number"
                step="0.01"
                min="0"
                max="1"
                hint="0-1 小数，如 0.85"
                value={draft.aiRecommendation.confidence}
                onChange={(e) => setRec("confidence", e.target.value)}
              />
            </div>
            <div style={{ ...GRID_STYLE, marginTop: "var(--ds-s3)" }}>
              <Field label="优势" hint="每行一条">
                <textarea
                  className="ds-field__control"
                  rows={4}
                  value={draft.aiRecommendation.strengths}
                  onChange={(e) => setRec("strengths", e.target.value)}
                />
              </Field>
              <Field label="顾虑" hint="每行一条">
                <textarea
                  className="ds-field__control"
                  rows={4}
                  value={draft.aiRecommendation.concerns}
                  onChange={(e) => setRec("concerns", e.target.value)}
                />
              </Field>
              <Field label="关键观察" hint="每行一条">
                <textarea
                  className="ds-field__control"
                  rows={4}
                  value={draft.aiRecommendation.keyPoints}
                  onChange={(e) => setRec("keyPoints", e.target.value)}
                />
              </Field>
            </div>
          </div>
        </div>

        <div className="uim-rep-footer">
          <Button
            variant="primary"
            size="md"
            onClick={handleSave}
            loading={saving}
            disabled={saving}
          >
            {saving ? "保存中..." : "保存修改"}
          </Button>
          {saved ? (
            <span className="uim-rep-saved">已保存</span>
          ) : null}
          {error ? (
            <span
              role="alert"
              className="uim-rep-err"
            >
              保存失败：{error}
            </span>
          ) : null}
        </div>
      </CardBody>
    </Card>
  );
}
