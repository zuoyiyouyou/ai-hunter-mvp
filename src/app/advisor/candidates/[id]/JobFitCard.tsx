// AI Hunter · 岗位适配卡 (2026-11-29)
//
// 与四维画像卡并列, 但回答的是另一个问题:
//   四维画像 = 这个人有多强           (通用, 与岗位无关)
//   岗位适配 = 这个人跟这个岗位有多合   (只对某个岗位成立)
//
// 两者经常不一致, 而不一致本身是最有用的信息:
//   综合高 + 适配低 → 强, 但不是这个方向
//   综合低 + 适配高 → 方向对, 底子薄 (可培养 / 可压价)
//
// 设计约束同画像卡: 颜色全走 CSS 变量, 无硬编码 hex, 无 emoji。
// 依据不足时必须显式提示 —— 自动派生的要求不如手写口径可靠, 不能让 HR 当成硬结论。

import Link from "next/link";
import type { FitCheck, JobFitWithProfile, JobRequirement } from "@/lib/job-fit";

/** 候选人在跟的项目 (用于"项目 + 阶段 + 加入日期"标题与多项目切换) */
export interface JobFitProjectTab {
  projectId: string;
  projectTitle: string;
  stageLabel: string;
  updatedAt: string;
}

const TONE: Record<string, string> = {
  高度匹配: "var(--ds-ok-ink)",
  基本匹配: "var(--ds-accent)",
  勉强可行: "var(--ds-warn-ink)",
  不匹配: "var(--ds-danger-ink)",
  数据不足: "var(--ds-text-3)",
};

function Bar({ score }: { score: number | null }) {
  const w = score === null ? 0 : Math.max(0, Math.min(100, score));
  const tone = score === null ? "var(--ds-text-3)" : score >= 80 ? "var(--ds-ok-ink)" : score >= 60 ? "var(--ds-accent)" : "var(--ds-warn-ink)";
  return (
    <div className="jfc-bar">
      <div className="jfc-bar-fill" style={{ width: `${w}%`, background: tone }} />
    </div>
  );
}

export default function JobFitCard({
  fit,
  req,
  projectTitle,
  projectId,
  projects,
}: {
  fit: JobFitWithProfile;
  req: JobRequirement;
  projectTitle: string;
  /** 当前展示适配分的项目 id (与 projects 里某项对应) */
  projectId?: string;
  /** 候选人在跟的全部项目 (多项目时可点切换, 走 ?projectId=) */
  projects?: JobFitProjectTab[];
}) {
  const tone = TONE[fit.verdict] || "var(--ds-text-3)";
  const delta =
    fit.fit !== null && fit.overallScore !== null ? fit.fit - fit.overallScore : null;
  // 2026-12-18: 原来页面顶部有一张「项目卡」显示项目名/阶段/日期 + 一个永远为"未评分"的分数
  //   (ProjectCandidate.currentMatchScore 全仓无人写入), 与这张卡显示的岗位适配分口径打架。
  //   ⇒ 项目名/阶段/日期并入本卡头部, 未评分卡删除; 多项目时在卡内切换。
  const activeMeta = projects?.find((p) => p.projectId === projectId) || (projects?.length === 1 ? projects[0] : undefined);
  const joinedText = activeMeta?.updatedAt
    ? (() => {
        const d = new Date(activeMeta.updatedAt);
        return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("zh-CN");
      })()
    : "";

  return (
    <div className="ds-card jfc-card">
      <div className="jfc-head">
        <h2 className="jfc-title">岗位适配</h2>
        <span className="jfc-proj-title">{projectTitle}</span>
        {activeMeta && (
          <span className="jfc-meta">
            {activeMeta.stageLabel}
            {joinedText ? ` · ${joinedText}` : ""}
          </span>
        )}
      </div>

      {/* 多项目: 卡内切换当前评估的项目 (服务端按 ?projectId= 重算, 无需额外接口) */}
      {projects && projects.length > 1 && (
        <div className="jfc-tabs">
          {projects.map((p) => (
            <Link
              key={p.projectId}
              href={`?projectId=${encodeURIComponent(p.projectId)}`}
              className={`ds-btn ds-btn--sm ${p.projectId === projectId ? "ds-btn--primary" : "ds-btn--default"} jfc-tab`}
            >
              {p.projectTitle}
            </Link>
          ))}
        </div>
      )}

      <div className="jfc-hint">
        四维画像看「人有多强」, 这里看「跟这个岗位有多合」。两个分数不一致是正常的。
      </div>

      {/* 两个分数并列 */}
      <div className="jfc-scores">
        <div>
          <div className="jfc-label">岗位适配</div>
          <div className="jfc-fit-score" style={{ color: tone }}>
            {fit.fit === null ? "—" : fit.fit}
          </div>
          <div className="jfc-verdict" style={{ color: tone }}>{fit.verdict}</div>
        </div>
        <div>
          <div className="jfc-label">四维综合</div>
          <div className="jfc-overall-score">
            {fit.overallScore === null ? "—" : fit.overallScore}
          </div>
        </div>
        {delta !== null && (
          <div className="jfc-delta">
            {delta <= -15
              ? `人很强, 但方向偏差 ${Math.abs(delta)} 分 —— 建议先确认转岗意愿`
              : delta >= 15
                ? `方向很对口 (+${delta} 分), 通用分偏低 —— 值得单独看一眼`
                : "两个维度基本一致"}
          </div>
        )}
      </div>

      {/* 依据强度提示 */}
      {(fit.thinBasis || (req.notes && req.notes.length > 0)) && (
        <div className="jfc-basis">
          {fit.thinBasis && <div>岗位要求信息量不足, 结论已保守处理, 建议人工确认。</div>}
          {req.notes?.map((n, i) => (
            <div key={i}>{n}</div>
          ))}
        </div>
      )}

      {/* 分项明细 */}
      <div className="jfc-checks">
        {fit.checks.map((c: FitCheck) => (
          <div key={c.key} className="jfc-check-row">
            <span className="jfc-check-label">{c.label}</span>
            <span className="jfc-check-score">
              {c.score === null ? "—" : c.score}
            </span>
            <Bar score={c.score} />
            <span className="jfc-check-detail">{c.detail}</span>
          </div>
        ))}
      </div>

      {/* 缺口清单: 招聘方据此打电话 */}
      {fit.gaps.length > 0 && (
        <div className="jfc-gaps">
          <div className="jfc-gaps-title">需要确认的缺口</div>
          <ul className="jfc-gap-list">
            {fit.gaps.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="jfc-summary">{fit.summary}</div>
    </div>
  );
}
