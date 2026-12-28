"use client";

// AI Hunter · 简历 3 子表 Section
// 嵌入 /advisor/candidates/[id] 页面"完整简历"section 下方
// 显示候选人工作经历 / 项目经验 / 教育经历 (从 3 张子表读, 跟老 JSON 字段双存)
//
// 风格: 0 emoji, 纯文字标签 + 语义色 Tag, 单一强调色 + 中性灰

import { useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, EmptyState, Section, Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ResumeEditorModal, type ResumeEditorCandidate, type WorkExp, type ProjectExp, type Edu } from "./ResumeEditorModal";

interface WorkExperience {
  id: string;
  order: number;
  startDate?: string;
  endDate?: string;
  isCurrent: boolean;
  company: string;
  position?: string;
  department?: string;
  location?: string;
  description?: string;
  achievements?: string;
}

interface ProjectExperience {
  id: string;
  order: number;
  startDate?: string;
  endDate?: string;
  isCurrent: boolean;
  name: string;
  role?: string;
  company?: string;
  industry?: string;
  description?: string;
  achievements?: string;
  techStack?: string;
  teamSize?: number;
}

interface Education {
  id: string;
  order: number;
  startDate?: string;
  endDate?: string;
  isCurrent: boolean;
  school: string;
  degree?: string;
  major?: string;
  schoolTier?: string;
  location?: string;
  gpa?: string;
  honors?: string;
}

function formatDateRange(s?: string, e?: string, isCurrent?: boolean): string {
  if (!s && !e && !isCurrent) return "时间不详";
  const start = s || "?";
  const end = isCurrent ? "至今" : (e || "?");
  return `${start} → ${end}`;
}

export function ResumeSubSections({
  candidateId,
  candidate,
  initialWorks,
  initialProjects,
  initialEdus,
  id = "section-resume-sections",
  ariaLabel = "简历经历",
}: {
  candidateId: string;
  candidate?: ResumeEditorCandidate;
  /** 服务端预取的三张子表 (SSR 直接显示条数与内容, 不再先显示「工作 0 · 项目 0 · 教育 0」) */
  initialWorks?: WorkExperience[];
  initialProjects?: ProjectExperience[];
  initialEdus?: Education[];
  id?: string;
  ariaLabel?: string;
}) {
  const router = useRouter();
  const [works, setWorks] = useState<WorkExperience[]>(initialWorks ?? []);
  const [projects, setProjects] = useState<ProjectExperience[]>(initialProjects ?? []);
  const [edus, setEdus] = useState<Education[]>(initialEdus ?? []);
  const [loading, setLoading] = useState(false);
  // 默认展开 (服务端已预取; 刷新/编辑后用 fetchList 更新)
  const [loaded] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const fetchList = async () => {
    setLoading(true);
    setError(null);
    try {
      // 2026-12-10: 原来调 /api/admin/candidates/... ⇒ 顾问角色必然 403
      //   ⇒ 组件把错误吞掉后显示 "工作 0 · 项目 0 · 教育 0"
      //   ⇒ 顾问在人选页上永远看不到已入库的简历子表 (数据其实在库里)。
      //   改调顾问端自己的端点 (隔离口径与详情页一致)。
      const r = await fetch(`/api/advisor/candidates/${candidateId}/resume-sections`, { credentials: "same-origin" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.message || `HTTP ${r.status}`);
      setWorks(j.workExperiences || []);
      setProjects(j.projectExperiences || []);
      setEdus(j.educations || []);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Section
      id={id}
      ariaLabel={ariaLabel}
      title="简历经历"
      description={
        loaded
          ? `工作 ${works.length} · 项目 ${projects.length} · 教育 ${edus.length}`
          : undefined
      }
      actions={
        <div className="pg-row">
          <Button
            variant="ghost"
            size="sm"
            onClick={fetchList}
            disabled={loading}
          >
            {loading ? "刷新中..." : "刷新简历经历"}
          </Button>
          {candidate && (
            <Button variant="primary" size="sm" onClick={() => setEditing(true)}>
              编辑
            </Button>
          )}
        </div>
      }
    >
      {error && (
        <div className="pg-notice pg-notice--danger">
          <Icon name="x-circle" size={14} />
          <span>{error}</span>
        </div>
      )}

      {loaded && (
        <Card>
          <CardBody>
            <div className="pg-stack">
              {/* 工作经历 */}
              <SubSection title="工作经历" count={works.length}>
                {works.length === 0 ? (
                  <Empty text="暂无工作经历记录" />
                ) : (
                  works.map((w) => (
                    <div key={w.id} className="pg-sub__item">
                      <div className="pg-sub__row">
                        <div className="pg-row">
                          <span className="pg-strong">{w.company}</span>
                          {w.position && <span className="pg-sub">· {w.position}</span>}
                          {w.department && <span className="pg-muted">· {w.department}</span>}
                        </div>
                        <span className="pg-muted">{formatDateRange(w.startDate, w.endDate, w.isCurrent)}</span>
                      </div>
                      {w.location && (
                        <div className="pg-muted pg-icon-text">
                          <Icon name="pin" size={12} />
                          <span>{w.location}</span>
                        </div>
                      )}
                      {w.description && <div className="pg-sub pg-mt-2">{w.description}</div>}
                      {w.achievements && <div className="pg-sub pg-mt-2">{w.achievements}</div>}
                    </div>
                  ))
                )}
              </SubSection>

              {/* 项目经验 */}
              <SubSection title="项目经验" count={projects.length}>
                {projects.length === 0 ? (
                  <Empty text="暂无项目经验记录" />
                ) : (
                  projects.map((p) => (
                    <div key={p.id} className="pg-sub__item">
                      <div className="pg-sub__row">
                        <div className="pg-row">
                          <span className="pg-strong">{p.name}</span>
                          {p.role && <span className="pg-sub">· {p.role}</span>}
                          {p.company && <span className="pg-muted">· {p.company}</span>}
                        </div>
                        <span className="pg-muted">{formatDateRange(p.startDate, p.endDate, p.isCurrent)}</span>
                      </div>
                      {p.techStack && <div className="pg-muted">技术栈: {p.techStack}</div>}
                      {p.teamSize && <div className="pg-muted">团队规模: {p.teamSize} 人</div>}
                      {p.description && <div className="pg-sub pg-mt-2">{p.description}</div>}
                      {p.achievements && <div className="pg-sub pg-mt-2">{p.achievements}</div>}
                    </div>
                  ))
                )}
              </SubSection>

              {/* 教育经历 */}
              <SubSection title="教育经历" count={edus.length}>
                {edus.length === 0 ? (
                  <Empty text="暂无教育经历记录" />
                ) : (
                  edus.map((e) => (
                    <div key={e.id} className="pg-sub__item">
                      <div className="pg-sub__row">
                        <div className="pg-row">
                          <span className="pg-strong">{e.school}</span>
                          {e.degree && <span className="pg-sub">· {e.degree}</span>}
                          {e.major && <span className="pg-sub">· {e.major}</span>}
                          {e.schoolTier && (
                            <Tag tone="accent" size="sm">{e.schoolTier}</Tag>
                          )}
                        </div>
                        <span className="pg-muted">{formatDateRange(e.startDate, e.endDate, e.isCurrent)}</span>
                      </div>
                      {e.location && (
                        <div className="pg-muted pg-icon-text">
                          <Icon name="pin" size={12} />
                          <span>{e.location}</span>
                        </div>
                      )}
                      {e.gpa && <div className="pg-muted">GPA: {e.gpa}</div>}
                      {e.honors && <div className="pg-sub pg-mt-2">{e.honors}</div>}
                    </div>
                  ))
                )}
              </SubSection>
            </div>
          </CardBody>
        </Card>
      )}

      {/* 编辑 modal (createPortal 修 stacking context) */}
      {editing && candidate && typeof document !== "undefined" && createPortal(
        <ResumeEditorModal
          candidate={candidate}
          initialWorks={works as WorkExp[]}
          initialProjects={projects as ProjectExp[]}
          initialEdus={edus as Edu[]}
          onClose={() => setEditing(false)}
          onSaved={() => {
            fetchList();
            setEditing(false);
            // 2026-12-14 (外部 Agent 反馈): 「保存后页面不刷新, 要手动 reload 才看到更新」。
            // 根因: ResumeEditorModal 存的不只是 3 张子表, 还有**基础信息**(姓名/职位/公司/年限…),
            // 而基础信息渲染在**父级 server component** 里 —— fetchList() 只重拉子表,
            // 刷不到父级 ⇒ 必须 router.refresh() 让整页 server 组件重渲染。
            router.refresh();
          }}
        />,
        document.body
      )}
    </Section>
  );
}

function SubSection({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div>
      <div className="pg-sub__hd">
        <span className="pg-strong">{title}</span>
        <span className="pg-muted">· {count} 条</span>
      </div>
      <div className="pg-stack pg-stack--tight">{children}</div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="pg-muted pg-icon-text">
      <Icon name="inbox" size={14} />
      <span>{text}</span>
    </div>
  );
}
