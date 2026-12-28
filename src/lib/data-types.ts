// AI Hunter · 纯类型定义 (2026-12-08 从 src/lib/data.ts 拆出)
//
// 为什么拆: data.ts 里有 265 行 mock 候选人数据, 而 client 组件为了一个
//   CURRENT_USER 把整个文件拉进 client bundle (占 AppShell 图 32%)。
//   把类型单独放一个纯类型模块 ⇒ client 侧 `import type` 会被完全擦除。
//
// 本文件【无任何运行时值】⇒ 不会进 client bundle 的运行时部分。

export type Role = 'advisor' | 'leader' | 'boss' | 'admin' | 'finance';

export type UserStatus = 'active' | 'offboarded';

export interface User {
  id: string;
  name: string;
  role: Role;
  title: string;
  email: string;
  avatar: string;
  initials: string;
  /** v0.7.7.2 新增: 在职 / 离职 状态, 默认在职 (active) */
  status?: UserStatus;
  /** v0.7.7.2 新增: 离职时间 (ISO string) */
  offboardedAt?: string;
  /** v0.8.17 新增: 直属上级 userId (manager 链, 走 access.ts 团队范围判断) */
  managerId?: string | null;
  /** 2026-12-15 新增: 飞书 openId (绑定后才收得到飞书通知) */
  openId?: string | null;
}

export type CandidateStage = 'sourced' | 'screened' | 'interview' | 'offer' | 'hired';
export type ClientTag = 'KA' | 'PS' | 'PRO' | 'MPC';

export interface Candidate {
  id: string;
  name: string;
  title: string;          // Java 架构师
  years: number;
  level: string;          // P6/P7
  location: string;
  currentCompany: string;
  currentLevel: string;   // 阿里 P7
  expectedSalary: string; // 65-80K
  aiScore: number;        // 0-100
  matchScore: number;     // 0-100
  stage: CandidateStage;
  tags: string[];
  avatar: string;
  initials: string;
  ownerId: string;        // 跟进顾问
  clientTag: ClientTag;
  clientName: string;
  position: string;
  lastContact: string;    // "2 天前"
  active: boolean;        // 跳槽意向
  /** v0.7.5.5 简历脱敏 (D1 #11 UI 集成): 候选人原始简历文本 (mock 演示用) */
  rawResumeText?: string;
  /** v0.7.7.15: 候选人手机/邮箱 (UI 拨打电话/发送邮件按钮接 tel:/mailto:) */
  phone?: string;
  email?: string;
}

export interface Client {
  id: string;
  name: string;
  industry: string;
  size: string;        // 100-500
  funding: string;     // D 轮 / 已上市
  tag: ClientTag;
  health: 'good' | 'fair' | 'poor';
  openPositions: number;
  revenue: string;     // ¥680K
  keyContact: string;
  lastContact: string;
  initials: string;
  avatar: string;
}

export interface Project {
  id: string;
  name: string;
  client: string;
  clientTag: ClientTag;
  candidates: number;       // 当前跟进候选人数
  offers: number;           // offer 阶段人数
  status: 'progress' | 'stalled' | 'completed';
  estimatedRevenue: string; // ¥86K
  openDays: number;         // 项目已开 N 天
  daysSinceProgress: number;
  ownerId: string;
}


export interface Task {
  id: string;
  title: string;
  desc: string;
  priority: 'high' | 'mid' | 'low';
  due: string;          // "14:00" / "今日" / "本周"
  type: 'call' | 'submit' | 'tag' | 'review';
  done: boolean;
}


export interface AIInsight {
  id: string;
  title: string;
  body: string;       // 可包含 **markdown**
  action?: string;
  actionLabel?: string;
  ts: string;
}

// =========================================================
// 项目 Mock 数据 (T2.2 飞书做深 - 批量排面试用)
// 注:生产应从 DB prisma.project 读取,这里仅供 UI 演示

export interface WeeklyReport {
  week: string;
  revenue: string;
  newClients: number;
  newHires: number;
  highlights: string[];
  risks: string[];
  nextWeek: string[];
  members: { name: string; avatar: string; submitted: number; interviews: number; hired: number; revenue: string; status: 'good' | 'fair' | 'poor' }[];
}

