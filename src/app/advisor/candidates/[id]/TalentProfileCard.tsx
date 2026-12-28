// AI Hunter · 人才画像卡 (2026-11-27)
//
// 四维画像呈现层: 雷达图 + 四维明细 + 细分赛道标签 + 成长曲线 + 证据链
// 服务端组件 (无 hooks / 无事件), 可直接在 server component 里渲染
//
// 设计约束: 颜色全走 CSS 变量, 无硬编码 hex / 无渐变 / 无 emoji
// 关联: src/lib/talent-profile.ts (数据), src/components/ds/RadarChart.tsx (雷达)

import RadarChart from "@/components/ds/RadarChart";
import type { SubIndicator, TalentProfile } from "@/lib/talent-profile";

const LEVEL_TONE: Record<string, string> = {
  S: "var(--ds-ok-ink)",
  A: "var(--ds-accent)",
  B: "var(--ds-warn-ink)",
  C: "var(--ds-warn-ink)",
  D: "var(--ds-danger-ink)",
  NA: "var(--ds-text-3)",
};

function SourceBadge({ source }: { source: SubIndicator["source"] }) {
  if (source === "missing") {
    return (
      <span className="tpc-source-badge">
        缺数据
      </span>
    );
  }
  if (source === "inferred") {
    return (
      <span className="tpc-source-badge">
        推断
      </span>
    );
  }
  return (
    <span className="tpc-source-badge tpc-source-badge--actual">
      实测
    </span>
  );
}

/** 带基准刻度的分数条 */
/**
 * 维度对比文案。第六十轮起改用「档位」而不是固定分值差 ——
 * 各维度离散度不同, 同样差 10 分在 growth 上是天花板、在 traits 上只是中上,
 * 所以统一表述为「处于参考样本前/后 25%」, 分值差只作补充。
 */
function benchText(d: TalentProfile["dimensions"][number]): string {
  if (d.vsBenchmark === null) return "";
  const diff = d.vsBenchmark >= 0 ? `高于中位 ${d.vsBenchmark} 分` : `低于中位 ${Math.abs(d.vsBenchmark)} 分`;
  if (d.band === "high") return `${diff} · 参考样本前 25%`;
  if (d.band === "low") return `${diff} · 参考样本后 25%`;
  return diff;
}

function ScoreBar({ score, benchmark }: { score: number | null; benchmark: number }) {
  const width = score === null ? 0 : Math.max(0, Math.min(100, score));
  const tone =
    score === null
      ? "var(--ds-text-3)"
      : score >= 80
        ? "var(--ds-ok-ink)"
        : score >= 65
          ? "var(--ds-accent)"
          : "var(--ds-warn-ink)";
  return (
    <div className="tpc-scorebar">
      <div
        className="tpc-scorebar-fill"
        style={{
          width: `${width}%`,
          background: tone,
          opacity: score === null ? 0.25 : 1,
        }}
      />
      {/* 基准刻度 */}
      <div
        className="tpc-scorebar-tick"
        style={{
          left: `${Math.max(0, Math.min(100, benchmark))}%`,
        }}
      />
    </div>
  );
}

/** 成长曲线 (职级 rank 时间序列 sparkline) */
function GrowthSpark({ points }: { points: TalentProfile["growth"]["points"] }) {
  if (points.length < 2) return null;
  const w = 300;
  const h = 64;
  const pad = 8;
  const maxRank = Math.max(...points.map((p) => p.rank), 1);
  const xs = points.map((_, i) => pad + (i * (w - pad * 2)) / Math.max(1, points.length - 1));
  const ys = points.map((p) => h - pad - (p.rank / maxRank) * (h - pad * 2));
  const line = xs.map((x, i) => `${x.toFixed(1)},${ys[i].toFixed(1)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="tpc-spark">
      <line x1={pad} y1={h - pad} x2={w - pad} y2={h - pad} stroke="var(--ds-divider)" strokeWidth={1} />
      <polyline points={line} fill="none" stroke="var(--ds-accent)" strokeWidth={2} strokeLinejoin="round" />
      {xs.map((x, i) => (
        <circle key={i} cx={x} cy={ys[i]} r={2.6} fill="var(--ds-accent)" />
      ))}
    </svg>
  );
}

export default function TalentProfileCard({ profile }: { profile: TalentProfile }) {
  const tone = LEVEL_TONE[profile.level] || "var(--ds-text-3)";
  const radarData = profile.dimensions.map((d) => ({ label: d.label, value: d.score }));
  // 2026-11-30 第二十九轮: 相对同批的定位。
  //
  // 为什么必须显示这个: 四维绝对分全挤在 63~73, 但四维均值之间本身有 11 分差
  // (基础 75.9 / 特质 64.9), 于是每个人的画像都长成"基础高、特质低"同一个形状 ——
  // HR 从绝对分里看不出"这个人相对强在哪"。相对定位把这个常量差扣掉之后,
  // 「最强维」才第一次成为可读信息: 改造前 40 人里 36 个"最强是基础条件", 改造后散成 8/11/13/8。
  const rel = profile.relative ?? null;
  const relOf = (key: string) => rel?.dimensions.find((d) => d.key === key) ?? null;
  const fmtZ = (z: number | null | undefined) => (z === null || z === undefined ? null : `${z >= 0 ? "+" : ""}${z.toFixed(1)}σ`);
  const strongest = rel?.strongest ? relOf(rel.strongest) : null;
  const weakest = rel?.weakest ? relOf(rel.weakest) : null;

  return (
    <div>
      {/* 综合分区 */}
      <div className="tpc-hero">
        <div className="tpc-score-col">
          <div className="tpc-overall-score" style={{ color: tone }}>
            {profile.overall === null ? "—" : profile.overall}
          </div>
          <div className="tpc-overall-caption">四维综合分</div>
        </div>
        <div className="tpc-hero-divider" />
        <div className="tpc-hero-main">
          <div className="tpc-hero-head">
            <span className="tpc-level-badge" style={{ background: tone }}>
              {profile.level}
            </span>
            <span className="tpc-level-label">{profile.levelLabel}</span>
            {profile.primaryTrackLabel && (
              <span className="tpc-track-tag">
                {profile.primaryTrackLabel}赛道
              </span>
            )}
          </div>
          <div className="tpc-summary">{profile.summary}</div>
          <div className="tpc-completeness">
            画像指标完整度 {Math.round(profile.completeness * 100)}%
            {profile.completeness < 0.7 && " · 建议补齐缺失项以提升画像可信度"}
            {" · 仅统计画像所需指标, 不含薪资/证照等字段"}
          </div>
        </div>
      </div>

      {/* 雷达图 + 四维条 */}
      <div className="tpc-radar-row">
        <div className="tpc-radar-col">
          <RadarChart data={radarData} benchmark={62} size={260} />
          <div className="tpc-radar-note">
            虚线为参考基准线, 非实测行业分位
          </div>
        </div>
        <div className="tpc-dims-col">
          {profile.dimensions.map((d) => (
            <div key={d.key}>
              <div className="tpc-dim-row">
                <div className="tpc-dim-label">{d.label}</div>
                <ScoreBar score={d.score} benchmark={d.benchmark} />
                <div className="tpc-dim-score">
                  {d.score === null ? "—" : d.score}
                </div>
                <div className="tpc-dim-weight">
                  {Math.round(d.weight * 100)}%
                </div>
              </div>
              <div className="tpc-dim-note">
                {d.score === null
                  ? d.note || "无可用数据"
                  : benchText(d)}
                {(() => {
                  const z = fmtZ(relOf(d.key)?.z);
                  if (!z) return null;
                  return (
                    <span className="tpc-rel-z" style={{ color: relOf(d.key)!.rank === 1 ? "var(--ds-accent-ink)" : "var(--ds-text-3)" }}>
                      相对同批 {z}
                      {relOf(d.key)!.rank === 1 ? " · 长板" : null}
                    </span>
                  );
                })()}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 相对定位小结 (2026-11-30 第二十九轮)
          绝对分看不出强弱, 这里直接给结论: 长板是哪维、短板是哪维、偏科程度多大。 */}
      {rel && rel.validDims >= 2 && strongest && weakest && (
        <div className="tpc-rel-summary">
          <div>
            <span className="tpc-rel-k">长板 </span>
            <span className="tpc-rel-v">{strongest.label}</span>
            <span className="tpc-rel-delta">{fmtZ(strongest.z)}</span>
          </div>
          <div>
            <span className="tpc-rel-k">短板 </span>
            <span className="tpc-rel-v">{weakest.label}</span>
            <span className="tpc-rel-delta tpc-rel-delta--low">{fmtZ(weakest.z)}</span>
          </div>
          <div>
            <span className="tpc-rel-k">偏科程度 </span>
            <span className="tpc-rel-spread">{rel.spread.toFixed(2)}</span>
            <span className="tpc-rel-k"> (四维 z 的组内离散)</span>
          </div>
          <div className="tpc-rel-baseline">
            基准 {rel.baseline.sampleSize} 份{rel.baseline.source.includes("架构") ? "架构岗" : ""}样本, 非行业分位
          </div>
        </div>
      )}

      {/* 细分赛道技能标签 */}
      {profile.skillTags.length > 0 && (
        <div className="tpc-section">
          <div className="tpc-sec-head">
            能力标签 · 细分赛道
          </div>
          <div className="tpc-tags">
            {profile.skillTags.map((t) => (
              <span
                key={`${t.track}-${t.name}`}
                className="tpc-skill-tag"
                style={{
                  borderColor: t.tier === "core" ? "var(--ds-accent-line)" : "var(--ds-border)",
                  background: t.tier === "core" ? "var(--ds-accent-soft)" : "var(--ds-surface)",
                  color: t.tier === "core" ? "var(--ds-accent-ink)" : "var(--ds-text-2)",
                }}
                title={`${t.track} · ${t.tier === "core" ? "核心技能" : "加分技能"}`}
              >
                {t.name}
              </span>
            ))}
          </div>
          {profile.tracks.length > 1 && (
            <div className="tpc-tracks-note">
              同时涉及赛道: {profile.tracks.slice(0, 3).map((t) => t.label).join(" / ")}
            </div>
          )}
        </div>
      )}

      {/* 四维明细 (证据链) */}
      <div className="tpc-section">
        <div className="tpc-sec-head tpc-sec-head--lg">
          四维明细 · 证据链
        </div>
        <div className="tpc-ev-list">
          {profile.dimensions.map((d) => (
            <div key={d.key} className="tpc-ev-dim">
              <div className="tpc-ev-dim-head">
                <span className="tpc-ev-dim-label">{d.label}</span>
                <span className="tpc-ev-dim-score">
                  {d.score === null ? "数据不足" : `${d.score} 分`}
                </span>
                {d.tags.map((t) => (
                  <span key={t} className="tpc-ev-tag">
                    {t}
                  </span>
                ))}
              </div>
              <div className="tpc-subs">
                {d.subs.map((s) => (
                  <div key={s.key} className="tpc-sub-row">
                    <span className="tpc-sub-label">{s.label}</span>
                    <span className="tpc-sub-score">
                      {s.score === null ? "—" : s.score}
                    </span>
                    {s.score !== null && s.strength < 0.7 && (
                      <span
                        title={`证据强度 ${s.strength.toFixed(2)} · 该分在维度加权中按 权重×${s.strength.toFixed(2)} 计入`}
                        className="tpc-weak-ev"
                      >
                        弱证据
                      </span>
                    )}
                    <SourceBadge source={s.source} />
                    <span className="tpc-sub-evidence" style={{ color: s.source === "missing" ? "var(--ds-text-3)" : "var(--ds-text-2)" }}>
                      {s.evidence}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 成长曲线 */}
      {profile.growth.points.length > 0 && (
        <div className="tpc-section">
          <div className="tpc-sec-head">
            成长轨迹 · 动态
          </div>
          <div className="tpc-growth-panel">
            <div className="tpc-growth-meta">
              <span>平均司龄 {profile.growth.avgTenure === null ? "—" : `${profile.growth.avgTenure} 年`}</span>
              <span>晋升 {profile.growth.promotions} 次</span>
              <span>
                {profile.growth.freshnessMonths === null
                  ? "活跃度未知"
                  : profile.growth.freshnessMonths <= 0
                    ? "当前在职"
                    : `最近经历距今 ${Math.round(profile.growth.freshnessMonths)} 个月`}
              </span>
              <span className="tpc-muted">{profile.growth.label}</span>
            </div>
            <GrowthSpark points={profile.growth.points} />
            <div className="tpc-growth-list">
              {profile.growth.points.slice(-5).map((p, i) => (
                <div key={i} className="tpc-growth-row">
                  <span className="tpc-growth-period">{p.period}</span>
                  <span className="tpc-grow">
                    {p.company} · {p.position}
                  </span>
                  <span className="tpc-muted">{p.rankLabel}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 优势 / 风险 / 缺口 */}
      <div className="tpc-sw-grid">
        <div>
          <div className="tpc-sw-title tpc-sw-title--ok">
            优势 · {profile.strengths.length}
          </div>
          <div className="tpc-list">
            {profile.strengths.length === 0 && (
              <div className="tpc-empty-note">暂无明显高于基准的维度</div>
            )}
            {profile.strengths.map((s, i) => (
              <div key={i} className="tpc-item">
                · {s}
              </div>
            ))}
          </div>
        </div>
        <div>
          <div className="tpc-sw-title tpc-sw-title--warn">
            风险 · {profile.risks.length}
          </div>
          <div className="tpc-list">
            {profile.risks.length === 0 && (
              <div className="tpc-empty-note">暂未发现低于基准的维度</div>
            )}
            {profile.risks.map((s, i) => (
              <div key={i} className="tpc-item">
                · {s}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 数据缺口 */}
      {profile.gaps.length > 0 && (
        <div className="tpc-panel-md">
          <div className="tpc-panel-title">
            数据缺口 · {profile.gaps.length} 项 (影响画像可信度)
          </div>
          <div className="tpc-list tpc-list--tight">
            {profile.gaps.slice(0, 6).map((g, i) => (
              <div key={i} className="tpc-item">
                · {g}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 补齐建议 (2026-11-30 第十六轮): 把"缺哪个子指标"翻译成"该补哪一栏" */}
      {profile.dataRequests && profile.dataRequests.length > 0 && (
        <div className="tpc-panel-md">
          <div className="tpc-panel-title">
            补齐建议 · 按收益排序
          </div>
          <div className="tpc-list tpc-list--gap6">
            {profile.dataRequests.slice(0, 3).map((r, i) => (
              <div key={i} className="tpc-item">
                <span className="tpc-item-field">{r.field}</span>
                <span className="tpc-muted">
                  {" "}→ 解锁 {r.missing.length} 项 (权重 {r.weight}): {r.missing.join(" / ")}
                </span>
              </div>
            ))}
            {profile.dataRequests.length > 3 && (
              <div className="tpc-empty-note">
                还有 {profile.dataRequests.length - 3} 栏可补, 详见接口 dataRequests
              </div>
            )}
          </div>
        </div>
      )}

      {/* AI 评语 */}
      <div className="h-ai-card tpc-ai-card">
        <div className="tpc-ai-label-row">
          <span className="ai-label">小有 · 画像结论</span>
        </div>
        <div className="ai-body tpc-ai-body">
          四维画像由简历结构化数据与最新评估记录推导, 不依赖人工打分。
          {profile.level === "NA"
            ? "当前数据完整度不足, 暂不出具等级结论。"
            : `综合 ${profile.overall} 分, ${profile.level} 级 · ${profile.levelLabel}。`}
          {profile.growth.slope !== null && ` 成长曲线显示${profile.growth.label}。`}
        </div>
      </div>

      {/* 推荐行动 */}
      <div>
        <div className="tpc-sec-head">推荐行动</div>
        <div className="tpc-list">
          {profile.nextActions.map((a, i) => (
            <div key={i} className="tpc-action-row">
              <span className="tpc-action-num">
                {i + 1}
              </span>
              {a}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
