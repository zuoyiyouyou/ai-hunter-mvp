// 顾问 OKR 数据 - mock 实现
// 接真 LLM/Prisma 后,这个文件会被 OKR API 替换
// 季度 = Q3 2026 (7-9 月)

import { CURRENT_USER } from "./data";

export type HealthLevel = "green" | "yellow" | "red";

export interface KeyResult {
  id: string;
  title: string;
  unit: string;             // 单 / 元 / 人 / 篇
  current: number;
  target: number;
  /** 越高越好 / 越低越好(平均周期) */
  direction: "up" | "down";
  /** 0-1,当前/目标 */
  progress: number;
  health: HealthLevel;
  trend: number[];          // 近 8 周数据
  note?: string;
}

export interface Objective {
  id: string;
  title: string;
  weight: number;           // 权重 0-1
  krs: KeyResult[];
}

export interface OkrSnapshot {
  user: { id: string; name: string; title: string; avatar: string; initials: string };
  quarter: string;
  startDate: string;
  endDate: string;
  objectives: Objective[];
  highlights: string[];
  concerns: string[];
  aiSummary: string;
  nextActions: string[];
}

function healthByProgress(p: number, dir: "up" | "down" = "up"): HealthLevel {
  if (dir === "up") {
    if (p >= 0.75) return "green";
    if (p >= 0.55) return "yellow";
    return "red";
  }
  if (p <= 0.75) return "green";
  if (p <= 1.0) return "yellow";
  return "red";
}

function clamp01(n: number) { return Math.max(0, Math.min(1, n)); }

export function getMyOkr(): OkrSnapshot {
  const objs: Objective[] = [
    {
      id: "o1",
      title: "完成 5 单,营收 ¥280K",
      weight: 0.5,
      krs: [
        {
          id: "o1-kr1",
          title: "成单数",
          unit: "单",
          current: 3,
          target: 5,
          direction: "up",
          progress: 0.6,
          health: healthByProgress(0.6),
          trend: [0.1, 0.2, 0.3, 0.3, 0.4, 0.5, 0.55, 0.6],
          note: "陈思远已入职,张明在 Offer,差 2 单",
        },
        {
          id: "o1-kr2",
          title: "营收",
          unit: "元",
          current: 186000,
          target: 280000,
          direction: "up",
          progress: 0.66,
          health: healthByProgress(0.66),
          trend: [0.15, 0.2, 0.3, 0.4, 0.5, 0.55, 0.6, 0.66],
        },
        {
          id: "o1-kr3",
          title: "平均推荐-入职周期",
          unit: "天",
          current: 28,
          target: 25,
          direction: "down",
          progress: 1.12,
          health: healthByProgress(1.12, "down"),
          trend: [22, 24, 25, 26, 27, 28, 28, 28],
          note: "超目标 3 天,需加快客户面试节奏",
        },
      ],
    },
    {
      id: "o2",
      title: "维护 30+ 活跃候选人池",
      weight: 0.3,
      krs: [
        {
          id: "o2-kr1",
          title: "活跃候选人数",
          unit: "人",
          current: 24,
          target: 30,
          direction: "up",
          progress: 0.8,
          health: healthByProgress(0.8),
          trend: [16, 18, 20, 21, 22, 23, 24, 24],
        },
        {
          id: "o2-kr2",
          title: "周新增沟通数",
          unit: "次",
          current: 18,
          target: 15,
          direction: "up",
          progress: 1.2,
          health: healthByProgress(1.2),
          trend: [10, 12, 14, 15, 16, 17, 18, 18],
          note: "超额完成 · 需保持",
        },
      ],
    },
    {
      id: "o3",
      title: "提升专业度,完成 1 个大厂案例",
      weight: 0.2,
      krs: [
        {
          id: "o3-kr1",
          title: "大厂 P7+ 入职",
          unit: "人",
          current: 1,
          target: 1,
          direction: "up",
          progress: 1.0,
          health: healthByProgress(1.0),
          trend: [0, 0, 0, 0, 0, 1, 1, 1],
          note: "某候选人(某大厂 P7)已入职, 案例达成",
        },
        {
          id: "o3-kr2",
          title: "行业洞察撰写",
          unit: "篇",
          current: 1,
          target: 2,
          direction: "up",
          progress: 0.5,
          health: healthByProgress(0.5),
          trend: [0, 0, 0, 0, 1, 1, 1, 1],
          note: "差 1 篇,可由小有辅助生成",
        },
      ],
    },
  ];

  // 加权整体进度
  const totalProgress = objs.reduce((s, o) => {
    const oProgress = o.krs.reduce((a, k) => a + clamp01(k.progress) * o.weight / o.krs.length, 0);
    return s + oProgress;
  }, 0);

  return {
    user: {
      id: CURRENT_USER.id,
      name: CURRENT_USER.name,
      title: CURRENT_USER.title,
      avatar: CURRENT_USER.avatar,
      initials: CURRENT_USER.initials,
    },
    quarter: "Q3 2026",
    startDate: "2026-07-01",
    endDate: "2026-09-30",
    objectives: objs,
    highlights: [
      "陈思远成功入职蚂蚁集团(¥86K)",
      "王晓明面试中,匹配度 88%",
      "周新增沟通超额 20%",
    ],
    concerns: [
      "推荐-入职周期 28 天,超目标 3 天",
      "活跃候选人池差 6 人",
      "行业洞察仅完成 1 篇",
    ],
    aiSummary: `${CURRENT_USER.name} 本季度整体进度 ${Math.round(totalProgress * 100)}%,8 个 KR 中绿 4 / 黄 3 / 红 1,核心风险在"成单节奏"(差 2 单)和"入职周期"(超 3 天)。按当前速度 Q3 末预计完成 4.2 单,差 0.8 单。`,
    nextActions: [
      "紧急:本周内推进张明 Offer 签约(避免 Q3 内流失)",
      "紧急:与客户对齐王晓明面试时间(目标 7 天内完成)",
      "短期:本周内补 6 个活跃候选人入池(优先电商方向)",
      "短期:补 1 篇行业洞察(小有可辅助生成初稿)",
      "中期:复盘 3 个超 25 天的项目,优化客户面试流程",
    ],
  };
}

export const HEALTH_COLOR: Record<HealthLevel, string> = {
  green: "var(--success)",
  yellow: "var(--warning)",
  red: "var(--danger)",
};

export const HEALTH_LABEL: Record<HealthLevel, string> = {
  green: "健康",
  yellow: "需关注",
  red: "落后",
};
