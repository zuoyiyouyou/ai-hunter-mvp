"use client";

/**
 * AI Hunter · T2.3A 首页 Dashboard
 * 设计目标: 客户进首页 5 秒能开始工作, 不用进菜单找
 * 5 大区块: 欢迎 Banner / 8 大 AI 工具 / 最近 3 候选人 / 关键数据 / 最近活动
 */

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Icon, type IconName } from "@/components/ui/Icon";
import styles from "./Dashboard.module.css";

interface RecentCandidate {
  id: string;
  name: string;
  position: string;
  company: string;
  /** 2026-12-11: 没有真实评分记录时为 null (界面显示"未评分"), 不再用姓名哈希编分 */
  score: number | null;
}

interface ActivityItem {
  time: string;
  text: string;
  tag?: string;
}

interface DashboardData {
  todayStats: {
    candidateCount: number;
    newToday: number;
    highScoreCount: number;
  };
  recentCandidates: RecentCandidate[];
  recentActivities: ActivityItem[];
  /** 2026-12-27 优化项 6: 入职后计数 (保证期中 / 已通过 / 未通过 / 逾期未入职) */
  postHire?: {
    probationing: number;
    passed: number;
    failed: number;
    overdue: number;
  };
}

interface Props {
  /** 显示名 (默认 "维护者"), 由页面从 session 注入 */
  userName?: string;
  /** 2026-12-23: 常用快捷入口 (页面从 nav-config 按角色生成: 我的客户/我的项目/公共人才库/AI 寻源/批量导入简历/录入简历/推荐/面试记录/Offer 管理/入职跟进) */
  quickLinks?: Array<{ label: string; href: string }>;
  /** 2026-12-28 品聘借鉴第 4 项: 首页经营指标条 / 阶段快捷入口 / 顾问排行榜 (服务端组件, 由 page.tsx 注入) */
  topSlot?: ReactNode;
}

// ============ 首页快捷入口 (2026-12-23 维护者: 把侧栏「主菜单」常用的几个放首页) ============
// 之前首页的「AI 工具」卡片重复且同页、又有 /tools 死链 → 改为侧栏主菜单常用项 (nav-config 单一真值源)。
// 同日二次调整: 「批量导入简历 / 录入简历」两卡 (原首页「简历录入」区) 放回「候选人」原来的位置,
//   「候选人」卡删掉 (维护者: 「这两列在候选人前面；删掉候选人」)。
// 这里只补卡片展示用的 icon + 一句说明 (label 必须与 HOME_QUICK_ENTRIES / nav-config 菜单文案一致)。
const QUICK_META: Record<string, { icon: IconName; desc: string }> = {
  我的客户: { icon: "building", desc: "客户公司与联系人" },
  我的项目: { icon: "folder", desc: "在招项目与进展" },
  公共人才库: { icon: "inbox", desc: "存量人才" },
  "AI 寻源": { icon: "sparkles", desc: "主动寻访候选人" },
  批量导入简历: { icon: "plus", desc: "一次最多 20 份, 拖进去一起解析, 逐条确认后入库" },
  录入简历: { icon: "user", desc: "一份一份录, 可以逐字确认" },
  推荐: { icon: "send", desc: "推荐报告与汇总" },
  面试记录: { icon: "calendar", desc: "客户面试安排与记录" },
  "Offer 管理": { icon: "memo", desc: "Offer 与状态" },
  入职跟进: { icon: "rocket", desc: "入职后 3 个月跟进" },
};

function getGreeting(h: number): string {
  if (h < 6) return "夜深了";
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

function formatTime(date: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function scoreClass(score: number | null): string {
  if (score == null) return "none";
  if (score >= 75) return "high";
  if (score >= 60) return "medium";
  return "low";
}

export default function Dashboard({ userName = "维护者", quickLinks = [], topSlot = null }: Props) {
  const [data, setData] = useState<DashboardData | null>(null);


  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    // cookie 鉴权 (与 ResumeRedactor v1.0 同标准), 不再透传 x-user-id
    fetch("/api/dashboard", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: DashboardData) => {
        if (!cancelled) setData(d);
      })
      .catch((err) => {
        console.warn("[Dashboard] fetch failed:", err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const greeting = now ? getGreeting(now.getHours()) : "您好";
  const todayLabel = now
    ? `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, "0")}-${now.getDate().toString().padStart(2, "0")}`
    : "";

  return (
    <div className={styles.dashboard}>
      {/* S8-a: 私有 topbar 已删 (双顶栏 + 视角硬链接绕过 navForRole), 壳统一由 AppShell 提供 */}
      <main className={styles.main}>
        {/* ===== 1. 欢迎 Banner ===== */}
        <section className={styles.welcome} aria-label="欢迎">
          <div className={styles.welcomeText}>
            <h1>
              {greeting},{userName}
            </h1>
            <p>
              今日 <strong>{data?.todayStats.newToday ?? "—"}</strong> 位新候选人入库 ·
              <strong> {data?.todayStats.highScoreCount ?? "—"}</strong> 位评分 ≥ 60 ·
              仓库共 <strong>{data?.todayStats.candidateCount ?? "—"}</strong> 位候选人
            </p>
          </div>
          {now && <div className={styles.welcomeTime}>{todayLabel} {formatTime(now)}</div>}
        </section>

        {/* ===== 1b. 经营指标条 / 阶段快捷入口 / 顾问排行榜 (2026-12-28 品聘借鉴第 4 项, 服务端组件) ===== */}
        {topSlot}

        {/* ===== 2. 快捷入口 (2026-12-23: 侧栏主菜单的常用项, 按角色由页面注入) ===== */}
        {quickLinks.length > 0 && (
          <section className={styles.section} aria-label="快捷入口">
            <div className={styles.sectionHeader}>
              <div>
                <h2 className={styles.sectionTitle}>快捷入口</h2>
                <p className={styles.sectionDesc}>常用功能一键直达 · 5 秒开始工作</p>
              </div>
            </div>
            <div className={styles.toolsGrid}>
              {quickLinks.map((item) => {
                const meta = QUICK_META[item.label] || { icon: "link" as IconName, desc: "" };
                return (
                  <Link key={item.href} href={item.href} className={styles.toolCard} aria-label={item.label}>
                    <div className={styles.toolIcon}>
                      <Icon name={meta.icon} size={22} />
                    </div>
                    <div className={styles.toolName}>{item.label}</div>
                    {meta.desc ? <p className={styles.toolDesc}>{meta.desc}</p> : null}
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {/* ===== 4. 关键数据 (前置,视觉重心) ===== */}
        <section className={styles.statsRow} aria-label="关键数据">
          <div className={styles.statCard}>
            <div className={styles.statIcon}><Icon name="user" size={22} /></div>
            <div className={styles.statBody}>
              <div className={styles.statValue}>{data?.todayStats.candidateCount ?? "—"}</div>
              <div className={styles.statLabel}>总候选人</div>
            </div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statIcon}><Icon name="plus" size={22} /></div>
            <div className={styles.statBody}>
              <div className={styles.statValue}>{data?.todayStats.newToday ?? "—"}</div>
              <div className={styles.statLabel}>
                今日新增
                {data && data.todayStats.newToday > 0 && (
                  <span className={styles.statDelta}>+{data.todayStats.newToday}</span>
                )}
              </div>
            </div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statIcon}><Icon name="check-circle" size={22} /></div>
            <div className={styles.statBody}>
              <div className={styles.statValue}>{data?.todayStats.highScoreCount ?? "—"}</div>
              <div className={styles.statLabel}>评分 ≥ 60</div>
            </div>
          </div>
        </section>

        {/* ===== 入职后统计 (2026-12-27 优化项 6) ===== */}
        <section className={styles.statsRow} aria-label="入职后统计">
          <div className={styles.statCard}>
            <div className={styles.statIcon}><Icon name="rocket" size={22} /></div>
            <div className={styles.statBody}>
              <div className={styles.statValue}>{data?.postHire?.probationing ?? "—"}</div>
              <div className={styles.statLabel}>保证期中</div>
            </div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statIcon}><Icon name="check-circle" size={22} /></div>
            <div className={styles.statBody}>
              <div className={styles.statValue}>{data?.postHire?.passed ?? "—"}</div>
              <div className={styles.statLabel}>已通过保证期</div>
            </div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statIcon}><Icon name="x-circle" size={22} /></div>
            <div className={styles.statBody}>
              <div className={styles.statValue}>{data?.postHire?.failed ?? "—"}</div>
              <div className={styles.statLabel}>未通过保证期</div>
            </div>
          </div>
          <div className={styles.statCard}>
            <div className={styles.statIcon}><Icon name="alert" size={22} /></div>
            <div className={styles.statBody}>
              <div className={styles.statValue}>{data?.postHire?.overdue ?? "—"}</div>
              <div className={styles.statLabel}>逾期未入职</div>
            </div>
          </div>
        </section>

        {/* ===== 3. 最近 3 候选人 ===== */}
        <section className={styles.section} aria-label="最近候选人">
          <div className={styles.sectionHeader}>
            <div>
              <h2 className={styles.sectionTitle}>最近候选人</h2>
              <p className={styles.sectionDesc}>按入库时间倒序 · 3 位</p>
            </div>
            <Link href="/advisor/candidates" className={styles.sectionLink}>查看全部 →</Link>
          </div>
          {loading ? (
            <div className={styles.candidatesGrid}>
              {[0, 1, 2].map((i) => (
                <div key={i} className={styles.candidateCard}>
                  <div className={`${styles.skeletonBar} uim-dash-skel-avatar`} />
                  <div className="uim-dash-flex1">
                    <div className={`${styles.skeletonBar} uim-dash-skel-60`} />
                    <div className={`${styles.skeletonBar} uim-dash-skel-80`} />
                  </div>
                </div>
              ))}
            </div>
          ) : (data?.recentCandidates.length ?? 0) === 0 ? (
            <div className={styles.empty}>暂无候选人, 去 <Link href="/advisor/candidates?import=single" className={styles.sectionLink}>简历解析</Link> 录入第一位</div>
          ) : (
            <div className={styles.candidatesGrid}>
              {data!.recentCandidates.map((c) => {
                const cls = scoreClass(c.score);
                return (
                  <div key={c.id} className={styles.candidateCard}>
                    <div className={`${styles.candidateAvatar} ${cls === "high" ? styles.high : ""}`} aria-hidden="true">
                      {c.name.slice(0, 1)}
                    </div>
                    <div className={styles.candidateInfo}>
                      <div className={styles.candidateName}>{c.name}</div>
                      <div className={styles.candidateMeta}>{c.position} · {c.company}</div>
                    </div>
                    <div className={`${styles.candidateScore} ${cls === "medium" ? styles.medium : cls === "low" ? styles.low : ""}`}>
                      {c.score == null ? (
                        <span className={styles.scoreUnit}>未评分</span>
                      ) : (
                        <>
                          {c.score}
                          <span className={styles.scoreUnit}>分</span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* ===== 5. 最近活动 ===== */}
        <section className={styles.section} aria-label="最近活动">
          <div className={styles.sectionHeader}>
            <div>
              <h2 className={styles.sectionTitle}>最近活动</h2>
              <p className={styles.sectionDesc}>最近 5 条操作记录</p>
            </div>
          </div>
          {loading ? (
            <div className={styles.activityList}>
              {[0, 1, 2].map((i) => (
                <div key={i} className={styles.activityItem}>
                  <div className={`${styles.skeletonBar} uim-dash-skel-time`} />
                  <div className={`${styles.skeletonBar} uim-dash-skel-flex`} />
                </div>
              ))}
            </div>
          ) : (data?.recentActivities.length ?? 0) === 0 ? (
            <div className={styles.empty}>暂无活动</div>
          ) : (
            <ul className={styles.activityList}>
              {data!.recentActivities.map((a, i) => (
                <li key={i} className={styles.activityItem}>
                  <span className={styles.activityTime}>{a.time}</span>
                  <span className={styles.activityText}>{a.text}</span>
                  {a.tag && <span className={styles.activityTag}>{a.tag}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
