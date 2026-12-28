// AI Hunter · 面试分项评分面板 (2026-11-30 第三十轮)
//
// 服务端组件: 只负责把历史评分渲出来 + 挂上录入表单。
//
// 为什么历史列表必须显示:
//   面试评分是 measured(强度 0.95) 直接进画像的, 比简历关键词(0.42~0.75)重要得多。
//   如果填完看不到, 就没人知道自己那次评分对画像产生了什么影响, 也就不会认真填。
//
// 为什么把"未评"和"0 分"分开显示:
//   四个字段都可空。空白意味着"这一轮没评这项", 画像侧会继续走简历推断;
//   而 0 分是明确的最差评价。两者混在一起会严重误导。

import { Section } from "@/components/ds";
import InterviewScoreForm from "./InterviewScoreForm";
import { SCORE_FIELDS, SCORE_FIELD_LABELS } from "@/lib/interview-score";

export interface InterviewScoreRow {
  id: string;
  round: number | null;
  interviewer: string | null;
  interviewedAt: Date | string | null;
  collaboration: number | null;
  resilience: number | null;
  innovation: number | null;
  cultureFit: number | null;
  note: string | null;
  /** 2026-12-17: manual=面试官手填 / ai=AI 面试评估结果, 顾问确认后写入 */
  source?: string | null;
}

function fmtDate(v: Date | string | null): string {
  if (!v) return "—";
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function toneOf(score: number | null): string {
  if (score === null) return "var(--ds-text-3)";
  if (score >= 80) return "var(--success)";
  if (score >= 65) return "var(--ds-accent)";
  return "var(--warning)";
}

export default function InterviewScorePanel({
  candidateId,
  scores,
}: {
  candidateId: string;
  scores: InterviewScoreRow[];
}) {
  // 下一轮号 = 已有最大轮次 + 1 (第三十七轮): 让面试官不用记自己面到第几轮。
  // 没有历史就从第 1 轮开始。
  const nextRound = scores.reduce((m, s) => Math.max(m, s.round ?? 1), 0) + 1;

  return (
    <Section
      id="section-interview-score"
      ariaLabel="面试分项评分"
      title="面试分项评分"
      description="四项软技能 · 有评分则按实测进画像 (强度 0.95), 无评分继续走简历推断"
    >

      {scores.length === 0 ? (
        <div className="isp-empty">
          还没有面试评分。当前协作 / 抗压 / 创新 / 文化契合四项只能靠简历关键词推断,
          覆盖率 57%~78% —— 没评的那部分在画像里是空的。
        </div>
      ) : (
        <div className="isp-table-wrap">
          <table className="isp-table">
            <thead>
              <tr>
                {["日期", "轮次", "面试官", ...SCORE_FIELDS.map((f) => SCORE_FIELD_LABELS[f]), "依据"].map((h) => (
                  <th
                    key={h}
                    className="isp-th"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {scores.map((s) => (
                <tr key={s.id}>
                  <td className="isp-td isp-td--nowrap">
                    {fmtDate(s.interviewedAt)}
                  </td>
                  <td className="isp-td isp-td--muted">
                    第 {s.round ?? 1} 轮
                  </td>
                  <td className="isp-td isp-td--muted">
                    {s.interviewer || "—"}
                    {s.source === "ai" && (
                      <span className="isp-ai-tag">AI 评估</span>
                    )}
                  </td>
                  {SCORE_FIELDS.map((f) => {
                    const v = s[f] as number | null;
                    return (
                      <td
                        key={f}
                        className="isp-td"
                        style={{
                          fontWeight: v === null ? 400 : 600,
                          color: toneOf(v),
                        }}
                      >
                        {v === null ? <span className="isp-unrated">未评</span> : v}
                      </td>
                    );
                  })}
                  <td
                    className="isp-td isp-note"
                    title={s.note || ""}
                  >
                    {s.note || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <InterviewScoreForm candidateId={candidateId} defaultRound={nextRound} />
    </Section>
  );
}
