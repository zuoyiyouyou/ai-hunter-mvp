// LLM 面板 · 数据安全隐私标签
// 用途: 在 LLM 面板顶部展示 5 大安全特性,提升客户对 LLM 数据安全的信心
// 约束: 用 Icon 组件的功能图标 (不用 emoji), 样式统一走 adm-privacy* 设计系统类

import { Icon } from "@/components/ui/Icon";

interface Badge {
  key: string;
  icon: React.ReactNode;
  title: string;
  desc: string;
}

const BADGES: Badge[] = [
  {
    key: "encryption",
    icon: <Icon name="lock" size={16} />,
    title: "API Key 加密",
    desc: "AES-256-GCM 加密存储,密钥永远不出系统",
  },
  {
    key: "domestic",
    icon: <Icon name="globe" size={16} />,
    title: "国内 LLM 优先",
    desc: "默认 MiniMax M3,数据不出境,符合国内合规",
  },
  {
    key: "no-training",
    icon: <Icon name="x-circle" size={16} />,
    title: "不训练用户数据",
    desc: "候选人数据不进入模型训练,完全隔离",
  },
  {
    key: "audit",
    icon: <Icon name="chart" size={16} />,
    title: "全量审计日志",
    desc: "每次 LLM 调用都记录,可追溯可审计",
  },
  {
    key: "delete",
    icon: <Icon name="trash" size={16} />,
    title: "一键删除",
    desc: "候选人和 Key 可立即彻底删除",
  },
];

export default function PrivacyBadges() {
  return (
    <section className="adm-privacy" aria-label="数据安全 5 大特性">
      <div className="adm-privacy__hd">
        <span className="adm-privacy__shield" aria-hidden="true">
          <Icon name="lock" size={20} />
        </span>
        <span className="adm-privacy__title">数据安全</span>
        <span className="adm-privacy__subtitle">5 大隐私承诺 · 候选人数据全生命周期保护</span>
      </div>
      <div className="adm-privacy__grid" role="list">
        {BADGES.map((b) => (
          <div key={b.key} className="adm-privacy__item" role="listitem">
            <div className="adm-privacy__icon" aria-hidden="true">
              {b.icon}
            </div>
            <div className="adm-privacy__content">
              <div className="adm-privacy__item-title">{b.title}</div>
              <div className="adm-privacy__item-desc">{b.desc}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
