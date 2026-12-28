"use client";

// AI Hunter · 简历子表编辑 Modal (v0.7.35 新增)
// 嵌入 /advisor/candidates/[id] 页面
// 从 ResumeSubSections "编辑" 按钮触发
//
// 5 段 UI 拆开 (路线 A 决策, 替代 v0.7.30.5 PDF 纯文字 编辑):
//   段 1: 基础信息 (name/email/phone/gender/age/location + 职业字段)
//   段 2: 工作经历 (WorkExperience 子表, 多条 add/remove/edit)
//   段 3: 项目经验 (ProjectExperience 子表)
//   段 4: 教育背景 (Education 子表)
//   段 5: 技能 / 自我评价 (skills/techStack JSON 字段)
//
// Save 行为:
//   - 段 1 + 段 5: PATCH /api/admin/candidates/[id]
//   - 段 2/3/4: POST /api/admin/candidates/[id]/resume-sections (批量替换同步双存)
//
// 风格: 跟 DetailSections 简历 modal 一致 (createPortal + fixed + 100vw/100vh)

import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/ui/Icon";
import { Field } from "@/components/ds";

export interface ResumeEditorCandidate {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  gender: string | null;
  age: number | null;
  location: string | null;
  currentCompany: string | null;
  currentPosition: string | null;
  currentLevel: string | null;
  currentSalary: number | null;
  expectedSalary: number | null;
  totalWorkYears: number | null;
  skills: string | null;
  techStack: string | null;
}

export interface WorkExp {
  id?: string;
  order?: number;
  startDate?: string;
  endDate?: string;
  isCurrent?: boolean;
  company: string;
  position?: string;
  department?: string;
  location?: string;
  description?: string;
  achievements?: string;
}

export interface ProjectExp {
  id?: string;
  order?: number;
  startDate?: string;
  endDate?: string;
  isCurrent?: boolean;
  name: string;
  role?: string;
  company?: string;
  industry?: string;
  description?: string;
  achievements?: string;
  techStack?: string;
  teamSize?: number;
}

export interface Edu {
  id?: string;
  order?: number;
  startDate?: string;
  endDate?: string;
  isCurrent?: boolean;
  school: string;
  degree?: string;
  major?: string;
  schoolTier?: string;
  location?: string;
  gpa?: string;
  honors?: string;
}

interface Props {
  candidate: ResumeEditorCandidate;
  initialWorks: WorkExp[];
  initialProjects: ProjectExp[];
  initialEdus: Edu[];
  onClose: () => void;
  onSaved: () => void;
}

const TABS = [
  { key: "basic", label: "基础信息" },
  { key: "work", label: "工作经历" },
  { key: "project", label: "项目经验" },
  { key: "edu", label: "教育背景" },
  { key: "skill", label: "技能 / 自我评价" },
] as const;
type TabKey = typeof TABS[number]["key"];

const GENDER_OPTIONS = [
  { value: "", label: "未填" },
  { value: "男", label: "男" },
  { value: "女", label: "女" },
];
const LEVEL_OPTIONS = [
  { value: "", label: "未填" },
  { value: "P5", label: "P5" },
  { value: "P6", label: "P6" },
  { value: "P7", label: "P7" },
  { value: "P8", label: "P8" },
  { value: "M1", label: "M1" },
  { value: "M2", label: "M2" },
];

export function ResumeEditorModal({ candidate, initialWorks, initialProjects, initialEdus, onClose, onSaved }: Props) {
  // ===== 段 1: 基础信息 =====
  const [name, setName] = useState(candidate.name || "");
  const [email, setEmail] = useState(candidate.email || "");
  const [phone, setPhone] = useState(candidate.phone || "");
  const [gender, setGender] = useState(candidate.gender || "");
  const [age, setAge] = useState<string>(candidate.age?.toString() || "");
  const [location, setLocation] = useState(candidate.location || "");
  const [currentCompany, setCurrentCompany] = useState(candidate.currentCompany || "");
  const [currentPosition, setCurrentPosition] = useState(candidate.currentPosition || "");
  const [currentLevel, setCurrentLevel] = useState(candidate.currentLevel || "");
  const [currentSalary, setCurrentSalary] = useState<string>(candidate.currentSalary?.toString() || "");
  const [expectedSalary, setExpectedSalary] = useState<string>(candidate.expectedSalary?.toString() || "");
  const [totalWorkYears, setTotalWorkYears] = useState<string>(candidate.totalWorkYears?.toString() || "");

  // ===== 段 5: 技能 =====
  const [skills, setSkills] = useState(candidate.skills || "");
  const [techStack, setTechStack] = useState(candidate.techStack || "");

  // ===== 段 2/3/4: 3 子表 =====
  const [works, setWorks] = useState<WorkExp[]>(initialWorks);
  const [projects, setProjects] = useState<ProjectExp[]>(initialProjects);
  const [edus, setEdus] = useState<Edu[]>(initialEdus);

  const [tab, setTab] = useState<TabKey>("basic");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Esc 关闭 (保存中不打断)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saving, onClose]);

  // ===== 工具函数: 数组操作 =====
  const addWork = () => setWorks([...works, { company: "", isCurrent: false, startDate: "", endDate: "" }]);
  const removeWork = (i: number) => setWorks(works.filter((_, idx) => idx !== i));
  const updateWork = (i: number, patch: Partial<WorkExp>) => {
    const nw = [...works];
    nw[i] = { ...nw[i], ...patch };
    setWorks(nw);
  };

  const addProject = () => setProjects([...projects, { name: "", isCurrent: false, startDate: "", endDate: "" }]);
  const removeProject = (i: number) => setProjects(projects.filter((_, idx) => idx !== i));
  const updateProject = (i: number, patch: Partial<ProjectExp>) => {
    const np = [...projects];
    np[i] = { ...np[i], ...patch };
    setProjects(np);
  };

  const addEdu = () => setEdus([...edus, { school: "", isCurrent: false, startDate: "", endDate: "" }]);
  const removeEdu = (i: number) => setEdus(edus.filter((_, idx) => idx !== i));
  const updateEdu = (i: number, patch: Partial<Edu>) => {
    const ne = [...edus];
    ne[i] = { ...ne[i], ...patch };
    setEdus(ne);
  };

  // ===== Save =====
  const handleSave = async () => {
    if (saving) return;
    if (!name.trim()) {
      setError("姓名不能为空");
      setTab("basic");
      return;
    }
    setError(null);
    setSaving(true);

    try {
      // 段 1 + 段 5: PATCH /api/admin/candidates/[id]
      const basicPayload = {
        name: name.trim(),
        email: email.trim() || null,
        phone: phone.trim() || null,
        gender: gender || null,
        age: age ? parseInt(age, 10) : null,
        location: location.trim() || null,
        currentCompany: currentCompany.trim() || null,
        currentPosition: currentPosition.trim() || null,
        currentLevel: currentLevel || null,
        currentSalary: currentSalary ? parseFloat(currentSalary) : null,
        expectedSalary: expectedSalary ? parseFloat(expectedSalary) : null,
        totalWorkYears: totalWorkYears ? parseFloat(totalWorkYears) : null,
        skills: skills.trim() || null,
        techStack: techStack.trim() || null,
      };

      const basicRes = await fetch(`/api/admin/candidates/${candidate.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(basicPayload),
      });
      const basicJson = await basicRes.json();
      if (!basicJson.ok) {
        throw new Error(`基础信息保存失败: ${basicJson.message || basicJson.error || basicRes.status}`);
      }

      // 段 2/3/4: POST /api/admin/candidates/[id]/resume-sections
      // 清洗: 删空对象 (公司/项目/学校 为空)
      const cleanWorks = works
        .filter((w) => (w.company || "").trim())
        .map((w, i) => ({
          order: i,
          startDate: w.startDate || null,
          endDate: w.isCurrent ? null : (w.endDate || null),
          isCurrent: !!w.isCurrent,
          company: w.company,
          position: w.position || null,
          department: w.department || null,
          location: w.location || null,
          description: w.description || null,
          achievements: w.achievements || null,
        }));
      const cleanProjects = projects
        .filter((p) => (p.name || "").trim())
        .map((p, i) => ({
          order: i,
          startDate: p.startDate || null,
          endDate: p.isCurrent ? null : (p.endDate || null),
          isCurrent: !!p.isCurrent,
          name: p.name,
          role: p.role || null,
          company: p.company || null,
          industry: p.industry || null,
          description: p.description || null,
          achievements: p.achievements || null,
          techStack: p.techStack || null,
          teamSize: Number.isFinite(Number(p.teamSize)) ? Number(p.teamSize) : null,
        }));
      const cleanEdus = edus
        .filter((e) => (e.school || "").trim())
        .map((e, i) => ({
          order: i,
          startDate: e.startDate || null,
          endDate: e.isCurrent ? null : (e.endDate || null),
          isCurrent: !!e.isCurrent,
          school: e.school,
          degree: e.degree || null,
          major: e.major || null,
          schoolTier: e.schoolTier || null,
          location: e.location || null,
          gpa: e.gpa || null,
          honors: e.honors || null,
        }));

      const secRes = await fetch(`/api/admin/candidates/${candidate.id}/resume-sections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          workExperiences: cleanWorks,
          projectExperiences: cleanProjects,
          educations: cleanEdus,
        }),
      });
      const secJson = await secRes.json();
      if (!secJson.ok) {
        throw new Error(`简历子表保存失败: ${secJson.message || secJson.error || secRes.status}`);
      }

      onSaved();
      onClose();
    } catch (e: any) {
      setError(e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="pg-modal"
      role="dialog"
      aria-modal="true"
      aria-label="编辑简历"
      onClick={() => !saving && onClose()}
    >
      <div className="pg-modal__panel pg-modal__panel--wide pg-modal__panel--tall" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="pg-modal__hd">
          <h3 className="pg-modal__title">编辑简历 · {candidate.name}</h3>
          <div className="pg-row">
            <button className="ds-btn ds-btn--ghost ds-btn--sm" onClick={() => !saving && onClose()} disabled={saving}>取消</button>
            <button className="ds-btn ds-btn--primary ds-btn--sm" onClick={handleSave} disabled={saving}>
              {saving ? "保存中..." : "保存全部"}
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="pg-tabs">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`pg-tab ${tab === t.key ? "pg-tab--on" : ""}`}
            >
              {t.label}
              {t.key === "work" && works.length > 0 && <span className="pg-muted">·{works.length}</span>}
              {t.key === "project" && projects.length > 0 && <span className="pg-muted">·{projects.length}</span>}
              {t.key === "edu" && edus.length > 0 && <span className="pg-muted">·{edus.length}</span>}
            </button>
          ))}
        </div>

        {error && (
          <div className="pg-notice pg-notice--danger pg-mt-3 pg-mx-4">
            <Icon name="x-circle" size={14} />
            <span>{error}</span>
          </div>
        )}

        {/* Body */}
        <div className="pg-modal__bd pg-grow">
          {tab === "basic" && (
            <BasicTab
              name={name} setName={setName}
              email={email} setEmail={setEmail}
              phone={phone} setPhone={setPhone}
              gender={gender} setGender={setGender}
              age={age} setAge={setAge}
              location={location} setLocation={setLocation}
              currentCompany={currentCompany} setCurrentCompany={setCurrentCompany}
              currentPosition={currentPosition} setCurrentPosition={setCurrentPosition}
              currentLevel={currentLevel} setCurrentLevel={setCurrentLevel}
              currentSalary={currentSalary} setCurrentSalary={setCurrentSalary}
              expectedSalary={expectedSalary} setExpectedSalary={setExpectedSalary}
              totalWorkYears={totalWorkYears} setTotalWorkYears={setTotalWorkYears}
            />
          )}

          {tab === "work" && (
            <ListTab
              items={works}
              onAdd={addWork}
              onRemove={removeWork}
              onUpdate={updateWork}
              kind="work"
            />
          )}

          {tab === "project" && (
            <ListTab
              items={projects}
              onAdd={addProject}
              onRemove={removeProject}
              onUpdate={updateProject}
              kind="project"
            />
          )}

          {tab === "edu" && (
            <ListTab
              items={edus}
              onAdd={addEdu}
              onRemove={removeEdu}
              onUpdate={updateEdu}
              kind="edu"
            />
          )}

          {tab === "skill" && (
            <SkillTab
              skills={skills} setSkills={setSkills}
              techStack={techStack} setTechStack={setTechStack}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// =============== Tab 1: 基础信息 ===============
function BasicTab(props: {
  name: string; setName: (v: string) => void;
  email: string; setEmail: (v: string) => void;
  phone: string; setPhone: (v: string) => void;
  gender: string; setGender: (v: string) => void;
  age: string; setAge: (v: string) => void;
  location: string; setLocation: (v: string) => void;
  currentCompany: string; setCurrentCompany: (v: string) => void;
  currentPosition: string; setCurrentPosition: (v: string) => void;
  currentLevel: string; setCurrentLevel: (v: string) => void;
  currentSalary: string; setCurrentSalary: (v: string) => void;
  expectedSalary: string; setExpectedSalary: (v: string) => void;
  totalWorkYears: string; setTotalWorkYears: (v: string) => void;
}) {
  return (
    <div className="pg-stack">
      <SectionTitle>个人信息</SectionTitle>
      <Row>
        <Field label="姓名" required>
          <input className="ds-field__control" value={props.name} onChange={(e) => props.setName(e.target.value)} placeholder="必填" />
        </Field>
        <Field label="性别">
          <select className="ds-field__control" value={props.gender} onChange={(e) => props.setGender(e.target.value)}>
            {GENDER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <Field label="年龄">
          <input className="ds-field__control" type="number" value={props.age} onChange={(e) => props.setAge(e.target.value)} placeholder="例: 28" />
        </Field>
      </Row>
      <Row>
        <Field label="邮箱">
          <input className="ds-field__control" value={props.email} onChange={(e) => props.setEmail(e.target.value)} placeholder="example@domain.com" />
        </Field>
        <Field label="手机">
          <input className="ds-field__control" value={props.phone} onChange={(e) => props.setPhone(e.target.value)} placeholder="请输入手机号" />
        </Field>
      </Row>
      <Field label="所在地">
        <input className="ds-field__control" value={props.location} onChange={(e) => props.setLocation(e.target.value)} placeholder="例: 上海" />
      </Field>

      <SectionTitle>当前职业</SectionTitle>
      <Row>
        <Field label="当前公司">
          <input className="ds-field__control" value={props.currentCompany} onChange={(e) => props.setCurrentCompany(e.target.value)} placeholder="例: 阿里巴巴" />
        </Field>
        <Field label="当前职位">
          <input className="ds-field__control" value={props.currentPosition} onChange={(e) => props.setCurrentPosition(e.target.value)} placeholder="例: 高级产品经理" />
        </Field>
      </Row>
      <Row>
        <Field label="职级">
          <select className="ds-field__control" value={props.currentLevel} onChange={(e) => props.setCurrentLevel(e.target.value)}>
            {LEVEL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <Field label="工作年限">
          <input className="ds-field__control" type="number" step="0.5" value={props.totalWorkYears} onChange={(e) => props.setTotalWorkYears(e.target.value)} placeholder="例: 5.5" />
        </Field>
      </Row>
      <Row>
        <Field label="当前薪资(万)">
          <input className="ds-field__control" type="number" step="0.5" value={props.currentSalary} onChange={(e) => props.setCurrentSalary(e.target.value)} placeholder="例: 30" />
        </Field>
        <Field label="期望薪资(万)">
          <input className="ds-field__control" type="number" step="0.5" value={props.expectedSalary} onChange={(e) => props.setExpectedSalary(e.target.value)} placeholder="例: 45" />
        </Field>
      </Row>
    </div>
  );
}

// =============== Tab 2/3/4: 列表型 (工作/项目/教育) ===============
type Kind = "work" | "project" | "edu";

function ListTab({
  items, onAdd, onRemove, onUpdate, kind,
}: {
  items: any[];
  onAdd: () => void;
  onRemove: (i: number) => void;
  onUpdate: (i: number, patch: any) => void;
  kind: Kind;
}) {
  return (
    <div className="pg-stack">
      <div className="pg-sub__hd">
        <SectionTitle inline>
          {kind === "work" ? "工作经历" : kind === "project" ? "项目经验" : "教育经历"}
          <span className="pg-muted pg-ml-2">· {items.length} 条</span>
        </SectionTitle>
        <button className="ds-btn ds-btn--default ds-btn--sm" onClick={onAdd}>+ 新增一条</button>
      </div>

      {items.length === 0 ? (
        <div className="pg-empty-dashed">
          暂无数据, 点击右上「+ 新增一条」开始填写
        </div>
      ) : (
        items.map((it, i) => (
          <ItemCard key={i} kind={kind} index={i} onRemove={onRemove}>
            {kind === "work" && <WorkForm item={it} onChange={onUpdate.bind(null, i)} />}
            {kind === "project" && <ProjectForm item={it} onChange={onUpdate.bind(null, i)} />}
            {kind === "edu" && <EduForm item={it} onChange={onUpdate.bind(null, i)} />}
          </ItemCard>
        ))
      )}
    </div>
  );
}

function ItemCard({ kind, index, onRemove, children }: { kind: Kind; index: number; onRemove: (i: number) => void; children: React.ReactNode }) {
  return (
    <div className="pg-item-card">
      <div className="pg-sub__hd">
        <span className="pg-muted">第 {index + 1} 条</span>
        <button className="ds-btn ds-btn--ghost ds-btn--sm pg-btn-danger" onClick={() => onRemove(index)}>删除</button>
      </div>
      {children}
    </div>
  );
}

function WorkForm({ item, onChange }: { item: WorkExp; onChange: (p: Partial<WorkExp>) => void }) {
  return (
    <div className="pg-stack pg-stack--tight">
      <Row>
        <Field label="公司" required>
          <input className="ds-field__control" value={item.company || ""} onChange={(e) => onChange({ company: e.target.value })} />
        </Field>
        <Field label="职位">
          <input className="ds-field__control" value={item.position || ""} onChange={(e) => onChange({ position: e.target.value })} />
        </Field>
        <Field label="部门">
          <input className="ds-field__control" value={item.department || ""} onChange={(e) => onChange({ department: e.target.value })} />
        </Field>
      </Row>
      <Row>
        <Field label="开始 (YYYY-MM)">
          <input className="ds-field__control" placeholder="2020-01" value={item.startDate || ""} onChange={(e) => onChange({ startDate: e.target.value })} />
        </Field>
        <Field label="结束 (YYYY-MM)">
          <input className="ds-field__control" placeholder="2023-06" value={item.isCurrent ? "" : (item.endDate || "")} disabled={!!item.isCurrent} onChange={(e) => onChange({ endDate: e.target.value })} />
        </Field>
        <Field label="至今">
          <label className="pg-check-row">
            <input type="checkbox" checked={!!item.isCurrent} onChange={(e) => onChange({ isCurrent: e.target.checked, endDate: e.target.checked ? undefined : item.endDate })} />
            至今在职
          </label>
        </Field>
      </Row>
      <Field label="工作地点">
        <input className="ds-field__control" value={item.location || ""} onChange={(e) => onChange({ location: e.target.value })} placeholder="例: 北京" />
      </Field>
      <Field label="工作描述">
        <textarea className="ds-field__control" rows={3} value={item.description || ""} onChange={(e) => onChange({ description: e.target.value })} />
      </Field>
      <Field label="主要成就">
        <textarea className="ds-field__control" rows={2} value={item.achievements || ""} onChange={(e) => onChange({ achievements: e.target.value })} />
      </Field>
    </div>
  );
}

function ProjectForm({ item, onChange }: { item: ProjectExp; onChange: (p: Partial<ProjectExp>) => void }) {
  return (
    <div className="pg-stack pg-stack--tight">
      <Row>
        <Field label="项目名" required>
          <input className="ds-field__control" value={item.name || ""} onChange={(e) => onChange({ name: e.target.value })} />
        </Field>
        <Field label="角色">
          <input className="ds-field__control" value={item.role || ""} onChange={(e) => onChange({ role: e.target.value })} placeholder="例: 后端负责人" />
        </Field>
        <Field label="公司">
          <input className="ds-field__control" value={item.company || ""} onChange={(e) => onChange({ company: e.target.value })} />
        </Field>
      </Row>
      <Row>
        <Field label="开始 (YYYY-MM)">
          <input className="ds-field__control" placeholder="2020-01" value={item.startDate || ""} onChange={(e) => onChange({ startDate: e.target.value })} />
        </Field>
        <Field label="结束 (YYYY-MM)">
          <input className="ds-field__control" placeholder="2023-06" value={item.isCurrent ? "" : (item.endDate || "")} disabled={!!item.isCurrent} onChange={(e) => onChange({ endDate: e.target.value })} />
        </Field>
        <Field label="至今">
          <label className="pg-check-row">
            <input type="checkbox" checked={!!item.isCurrent} onChange={(e) => onChange({ isCurrent: e.target.checked, endDate: e.target.checked ? undefined : item.endDate })} />
            进行中
          </label>
        </Field>
      </Row>
      <Row>
        <Field label="技术栈">
          <input className="ds-field__control" value={item.techStack || ""} onChange={(e) => onChange({ techStack: e.target.value })} placeholder="例: React, Node.js, PostgreSQL" />
        </Field>
        <Field label="团队规模">
          <input className="ds-field__control" type="number" value={item.teamSize?.toString() || ""} onChange={(e) => onChange({ teamSize: e.target.value ? parseInt(e.target.value, 10) : undefined })} />
        </Field>
        <Field label="行业">
          <input className="ds-field__control" value={item.industry || ""} onChange={(e) => onChange({ industry: e.target.value })} />
        </Field>
      </Row>
      <Field label="项目描述">
        <textarea className="ds-field__control" rows={3} value={item.description || ""} onChange={(e) => onChange({ description: e.target.value })} />
      </Field>
      <Field label="项目成果">
        <textarea className="ds-field__control" rows={2} value={item.achievements || ""} onChange={(e) => onChange({ achievements: e.target.value })} />
      </Field>
    </div>
  );
}

function EduForm({ item, onChange }: { item: Edu; onChange: (p: Partial<Edu>) => void }) {
  return (
    <div className="pg-stack pg-stack--tight">
      <Row>
        <Field label="学校" required>
          <input className="ds-field__control" value={item.school || ""} onChange={(e) => onChange({ school: e.target.value })} />
        </Field>
        <Field label="专业">
          <input className="ds-field__control" value={item.major || ""} onChange={(e) => onChange({ major: e.target.value })} />
        </Field>
        <Field label="学历">
          <select className="ds-field__control" value={item.degree || ""} onChange={(e) => onChange({ degree: e.target.value })}>
            <option value="">未填</option>
            <option value="本科">本科</option>
            <option value="硕士">硕士</option>
            <option value="博士">博士</option>
            <option value="大专">大专</option>
            <option value="MBA">MBA</option>
          </select>
        </Field>
      </Row>
      <Row>
        <Field label="开始 (YYYY-MM)">
          <input className="ds-field__control" placeholder="2014-09" value={item.startDate || ""} onChange={(e) => onChange({ startDate: e.target.value })} />
        </Field>
        <Field label="结束 (YYYY-MM)">
          <input className="ds-field__control" placeholder="2018-06" value={item.isCurrent ? "" : (item.endDate || "")} disabled={!!item.isCurrent} onChange={(e) => onChange({ endDate: e.target.value })} />
        </Field>
        <Field label="至今">
          <label className="pg-check-row">
            <input type="checkbox" checked={!!item.isCurrent} onChange={(e) => onChange({ isCurrent: e.target.checked, endDate: e.target.checked ? undefined : item.endDate })} />
            在读
          </label>
        </Field>
      </Row>
      <Row>
        <Field label="学校层次">
          <input className="ds-field__control" value={item.schoolTier || ""} onChange={(e) => onChange({ schoolTier: e.target.value })} placeholder="例: 985 / 211 / 双一流" />
        </Field>
        <Field label="所在地">
          <input className="ds-field__control" value={item.location || ""} onChange={(e) => onChange({ location: e.target.value })} />
        </Field>
        <Field label="GPA">
          <input className="ds-field__control" value={item.gpa || ""} onChange={(e) => onChange({ gpa: e.target.value })} placeholder="例: 3.8/4.0" />
        </Field>
      </Row>
      <Field label="荣誉/奖项">
        <textarea className="ds-field__control" rows={2} value={item.honors || ""} onChange={(e) => onChange({ honors: e.target.value })} />
      </Field>
    </div>
  );
}

// =============== Tab 5: 技能 / 自我评价 ===============
function SkillTab({ skills, setSkills, techStack, setTechStack }: { skills: string; setSkills: (v: string) => void; techStack: string; setTechStack: (v: string) => void }) {
  return (
    <div className="pg-stack">
      <SectionTitle>技能 / 自我评价</SectionTitle>
      <Field label="技术栈" hint="逗号分隔, 例: React, Node.js, PostgreSQL, Docker">
        <textarea className="ds-field__control" rows={3} value={techStack} onChange={(e) => setTechStack(e.target.value)} placeholder="React, Node.js, PostgreSQL, Docker" />
      </Field>
      <Field label="技能标签" hint="逗号分隔, 例: TypeScript, 微服务架构, 大数据">
        <textarea className="ds-field__control" rows={3} value={skills} onChange={(e) => setSkills(e.target.value)} />
      </Field>
      <div className="pg-note-box">
        提示: 技能 / 技术栈 字段会以逗号分隔, AI 画像匹配会读取这两个字段。如果候选人还填写了「自我评价」「项目亮点」等长文本, 建议补到工作经历 / 项目经验的「描述」或「主要成就」中。
      </div>
    </div>
  );
}

// =============== 通用 ===============
function SectionTitle({ children, inline = false }: { children: React.ReactNode; inline?: boolean }) {
  return (
    <h4 className={`pg-sec-title ${inline ? "pg-sec-title--inline" : ""}`}>
      {children}
    </h4>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return <div className="pg-form-grid">{children}</div>;
}
