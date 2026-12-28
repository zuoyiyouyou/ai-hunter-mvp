// AI Hunter · 认证用静态数据 (2026-12-08 从 src/lib/data.ts 拆出)
//
// CURRENT_USER / TEAM_MEMBERS 是服务端鉴权的事实来源 (admin-auth.ts 用它解析身份)。
// 单独成文件 ⇒ client 组件要引用 CURRENT_USER 时不必带上 mock 候选人数据。

import type { Role, User, UserStatus } from "./data-types";

/**
 * 对外访问 URL 的唯一来源 (2026-12-13 开源适配)。
 *
 * 原来 3 处直接硬编码了生产域名 (生成 Offer 链接 / 看板链接 / 跟进链接),
 * 换域名要改代码, 而且对外发布会把内部域名一起带出去。
 * 现在统一走环境变量 NEXT_PUBLIC_APP_URL, 没配时兜底本地地址。
 */
export function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
}


export const CURRENT_USER: User = {
  id: 'u-1',
  name: '示例用户',
  role: 'advisor',
  title: '项目总监 · 事业三部 03 组',
  email: '',
  avatar: 'var(--ds-accent)',
  initials: '示',
};

export const TEAM_MEMBERS: User[] = [
  // ============== 示例用户 (4 角色一人, 示例身份) ==============
  { id: 'u-1', name: '示例用户', role: 'advisor', title: '项目总监 · 事业三部 03 组', email: '', avatar: 'var(--ds-accent)', initials: '示' },
  { id: 'u-7', name: '示例用户', role: 'leader', title: '项目总监 · 事业三部', email: '', avatar: 'var(--ds-accent)', initials: '示' },
  { id: 'u-8', name: '示例用户', role: 'boss', title: '本公司', email: '', avatar: 'var(--ds-accent)', initials: '示' },
  { id: 'u-9', name: '示例用户', role: 'admin', title: '系统管理员', email: '', avatar: 'var(--ds-accent)', initials: '示' },
  // v0.7.9: 新增 finance 角色 (示例用户一人 5 角色)
  { id: 'u-10', name: '示例用户', role: 'finance', title: '财务总监', email: '', avatar: 'var(--ds-accent)', initials: '示' },
  // ============== 5 个其他 mock 顾问 (团队 Pipeline 展示用) ==============
  { id: 'u-2', name: '顾问甲', role: 'advisor', title: '高级顾问 · KA 组', email: '', avatar: 'var(--ds-text-3)', initials: '甲' },
  { id: 'u-3', name: '顾问乙', role: 'advisor', title: '顾问 · PS 组', email: '', avatar: 'var(--ds-text-1)', initials: '乙' },
  { id: 'u-4', name: '顾问丙', role: 'advisor', title: '顾问 · PS 组', email: '', avatar: 'var(--ds-text-3)', initials: '丙' },
  { id: 'u-5', name: '顾问丁', role: 'advisor', title: '顾问 · 新人组', email: '', avatar: 'var(--ds-text-2)', initials: '丁' },
  { id: 'u-6', name: '顾问戊', role: 'advisor', title: '顾问 · 新人组', email: '', avatar: 'var(--ds-text-4)', initials: '戊' },
];

