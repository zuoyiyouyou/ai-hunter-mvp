// AI Hunter · 演示 / 原型用 mock 数据 (2026-12-08 从 src/lib/data.ts 拆出)
//
// 这些是【假数据】(265 行 mock 候选人等), 只给 demo / 原型页面用。
// 拆出来是为了让 client bundle 不再把它们带上 —— 见 data-types.ts 的说明。

import type { AIInsight, Candidate, CandidateStage, Client, ClientTag, Project, Role, Task, User, UserStatus, WeeklyReport } from "./data-types";

/**
 * 2026-12-11 (维护者拍板): **生产系统不保留任何 mock/演示数据**。
 *
 * 之前这些数组在生产也直接渲染 ⇒ 老板端看到 "128 家活跃客户 / 营收 ¥4.82M / 回款率 96%"，
 * 而库里真实的 Client / Project 都是 0 行 —— 页面全是假数字, 看的人会当真。
 *
 * 处置: 生产环境一律返回空数组 (页面自然走空态), 本地开发/原型保留假数据方便调试。
 *
 * ⚠️ TEAM_MEMBERS / AI_PERSONA **不在这份清单里**:
 *   - TEAM_MEMBERS 是**鉴权的静态名单**(admin-auth.ts 靠它解析身份), 删了全站鉴权崩
 *   - AI_PERSONA 是小有的人格设定与话术模板, 属产品设定不是"数据"
 */

const MOCK_CANDIDATES: Candidate[] = [
  {
    id: 'c-1', name: '示例候选人A', title: 'Java 架构师', years: 10, level: 'P7', location: '北京', currentCompany: '阿里巴巴', currentLevel: 'P7', expectedSalary: '65-80K · 14薪',
    aiScore: 92, matchScore: 88, stage: 'interview',
    tags: ['Java 资深', '分布式', '高并发', '阿里背景', '大促经验'],
    avatar: 'var(--ds-text-2)', initials: '王', ownerId: 'u-1', clientTag: 'KA', clientName: '蚂蚁集团', position: '高级架构师',
    lastContact: '2 天前', active: true,
    phone: '138****0000', email: '（略）',
    rawResumeText: `示例候选人A
男, 1988 年 3 月出生
手机: 138****0000
邮箱: （略）
微信号: （略）
身份证: （略）

【教育经历】
2006-2010 清华大学 计算机科学与技术 本科
GPA 3.9/4.0, 国家奖学金, ACM-ICPC 亚洲区金牌

【工作经历】
2010-2015 百度 高级工程师 → 技术经理
- 凤巢广告系统从 0 到 1 建设, 支撑日均 100 亿次广告请求
- 带 10 人小组, 跨部门协调 20+ 协作方
- 获 2014 年百度最佳员工 (T11 晋升)

2015-2020 阿里巴巴 P7 高级技术专家
- 淘宝订单中台架构师, 支撑双 11 日均 1 亿订单
- 推动 Service Mesh 在阿里的全面落地
- 带 15 人团队, 培养出 3 个 P7

2020-至今 蚂蚁集团 P7 资深架构师
- 主导支付链路由 0 到 1 升级, 跨机房容灾
- 推动 Kubernetes/Service Mesh/可观测性体系落地
- 双 11 资金安全 0 故障, 获 CEO 特别奖

【技能】
Java, Python, Go, Kubernetes, Service Mesh (Istio/Envoy), MySQL, Redis, Kafka, Flink, 阿里云原生

【项目经验】
1. 蚂蚁支付路由: 1 亿 QPS, 99.999% 可用性, 资金 0 故障
2. 淘宝订单中台: 日均 1 亿订单, 99.99% 可用性
3. 凤巢广告: 100 亿次/日, CTR 提升 25%

【自我评价】
10 年大厂高并发架构经验, 擅长分布式系统 / 高可用设计 / 中间件 / 跨团队协调。`,
  },
  {
    id: 'c-2', name: '示例候选人B', title: 'Java 架构师', years: 8, level: 'P6', location: '北京', currentCompany: '京东', currentLevel: 'P7', expectedSalary: '60-75K',
    aiScore: 88, matchScore: 92, stage: 'hired',
    tags: ['Java 资深', '电商背景', '稳定性强'],
    avatar: 'var(--ds-text-2)', initials: '陈', ownerId: 'u-1', clientTag: 'KA', clientName: '蚂蚁集团', position: '高级架构师',
    lastContact: '5 天前', active: true,
    rawResumeText: `示例候选人B
男, 1990 年 8 月出生
手机: 138****0000
邮箱: （略）
微信号: （略）
QQ: 987654321
身份证: （略）

【教育经历】
2008-2012 北京航空航天大学 软件工程 本科
GPA 3.6/4.0

【工作经历】
2012-2016 京东商城 高级工程师
- 京东订单系统重构, 性能提升 3 倍
- 618 大促核心链路 owner

2016-2020 京东 P7 架构师
- 主导京东物流调度系统从单体到微服务
- 推动全链路压测体系建设

2020-至今 京东零售 P7
- 京东秒杀系统架构师, 支撑百万级 QPS
- 推动 Service Mesh 落地

【技能】
Java, Spring Cloud, Dubbo, MySQL, Redis, Kafka, Elasticsearch, Docker, Kubernetes

【项目经验】
1. 京东秒杀: 100 万 QPS, 99.99% 可用性
2. 京东物流调度: 配送时效提升 20%
3. 京东订单中台: 日均 5000 万订单`,
  },
  {
    id: 'c-3', name: '示例候选人C', title: 'Java 工程师', years: 7, level: 'P6', location: '北京', currentCompany: '美团', currentLevel: 'P6', expectedSalary: '55-70K',
    aiScore: 78, matchScore: 78, stage: 'offer',
    tags: ['Java 资深', '电商', 'P6'],
    avatar: 'var(--ds-text-1)', initials: '张', ownerId: 'u-1', clientTag: 'PS', clientName: '美团', position: '后端架构',
    lastContact: '1 小时前', active: true,
    rawResumeText: `示例候选人C
男, 1991 年 5 月出生
手机: 138****0000
邮箱: （略）
微信号: （略）
身份证: （略）

【教育经历】
2009-2013 北京邮电大学 计算机科学 本科
GPA 3.5/4.0

【工作经历】
2013-2017 百度外卖 后端工程师
- 订单调度系统开发
- 高峰期 20 万 QPS

2017-至今 美团 P6 高级开发
- 外卖配送调度优化, 时效提升 15%
- 推动单元测试覆盖率从 30% 提升到 80%

【技能】
Java, Spring Boot, MySQL, Redis, Kafka, Elasticsearch

【项目经验】
1. 美团配送调度: 日均 5000 万单
2. 百度外卖订单: 20 万 QPS`,
  },
  {
    id: 'c-4', name: '示例候选人D', title: '前端工程师', years: 5, level: 'P5', location: '上海', currentCompany: '字节跳动', currentLevel: 'P5', expectedSalary: '40-55K',
    aiScore: 82, matchScore: 78, stage: 'screened',
    tags: ['前端', 'React', 'TypeScript'],
    avatar: 'var(--ds-text-1)', initials: '李', ownerId: 'u-3', clientTag: 'PRO', clientName: '字节跳动', position: '高级前端',
    lastContact: '3 天前', active: false,
    rawResumeText: `示例候选人D
女, 1993 年 11 月出生
手机: 138****0000
邮箱: （略）
微信号: （略）
身份证: （略）

【教育经历】
2011-2015 复旦大学 软件工程 本科
GPA 3.7/4.0, 校级奖学金

【工作经历】
2015-2018 美团点评 前端工程师
- 商家管理后台从 Backbone 迁移到 React
- 推动前端工程化 (Webpack 4 升级, CI 体系建设)

2018-至今 字节跳动 P5 高级前端
- 抖音电商商家端架构师
- 推动 TypeScript 全面落地
- 组件库 Byte Design 核心贡献者

【技能】
React, TypeScript, Webpack, Vite, Node.js, GraphQL, Design System

【项目经验】
1. 抖音电商商家端: 100 万 DAU
2. Byte Design 组件库: 80+ 组件
3. 美团商家后台: 30 万商家使用`,
  },
  {
    id: 'c-5', name: '示例候选人E', title: '产品经理', years: 6, level: 'P6', location: '北京', currentCompany: '滴滴', currentLevel: 'P6', expectedSalary: '50-65K',
    aiScore: 64, matchScore: 64, stage: 'sourced',
    tags: ['产品', 'B 端', '出行'],
    avatar: 'var(--ds-text-3)', initials: '赵', ownerId: 'u-2', clientTag: 'MPC', clientName: '滴滴', position: '高级产品',
    lastContact: '8 天前', active: false,
    rawResumeText: `示例候选人E
男, 1992 年 7 月出生
手机: 138****0000
邮箱: （略）
微信号: （略）
身份证: （略）

【教育经历】
2010-2014 中国人民大学 工商管理 本科
2014-2016 清华大学经管学院 MBA

【工作经历】
2016-2019 滴滴出行 P5 产品经理
- 司机端订单分配策略
- 推动从抢单到派单的产品转型

2019-至今 滴滴 P6 高级产品
- 国际化产品 (DiDi Latam / Japan)
- 拉美市场日活突破 500 万
- 推动 AI 派单算法在海外落地

【技能】
产品规划, 数据分析, A/B Testing, SQL, Axure, Figma, 用户研究

【项目经验】
1. DiDi Latam 派单系统: 500 万 DAU
2. 国内派单策略: 接驾时长下降 8%
3. 司机成长体系: 月活提升 15%`,
  },
  {
    id: 'c-6', name: '示例候选人F', title: '架构师', years: 9, level: 'P7', location: '杭州', currentCompany: '阿里巴巴', currentLevel: 'P7', expectedSalary: '70-85K',
    aiScore: 95, matchScore: 92, stage: 'hired',
    tags: ['架构', '阿里背景', '稳定性强'],
    avatar: 'var(--ds-text-3)', initials: '刘', ownerId: 'u-2', clientTag: 'KA', clientName: '阿里', position: '资深架构',
    lastContact: '12 天前', active: false,
    rawResumeText: `示例候选人F
男, 1987 年 6 月出生
手机: 138****0000
邮箱: （略）
微信号: （略）
身份证: （略）

【教育经历】
2005-2009 浙江大学 计算机科学与技术 本科
GPA 3.8/4.0

【工作经历】
2009-2014 淘宝 P5 → P6
- 淘宝商品中心架构师
- 双 11 稳定性 owner

2014-2019 阿里云 P7
- RDS 核心开发, 支撑阿里云数据库业务
- 推动 PolarDB 从 0 到 1 落地

2019-至今 阿里巴巴 P7 资深架构
- 阿里云数据库团队 Tech Lead
- PolarDB X 存算分离架构师
- 带领 20 人团队, 产出 5 项专利

【技能】
Java, C++, MySQL, PolarDB, 分布式系统, 高可用, 性能优化, 内核开发

【项目经验】
1. PolarDB X: 阿里云核心数据库产品
2. 淘宝商品中心: 10 亿 SKU
3. RDS: 阿里云数据库 PaaS, 100 万实例`,
  },
  {
    id: 'c-7', name: '示例候选人G', title: '算法工程师', years: 6, level: 'P6', location: '北京', currentCompany: '百度', currentLevel: 'P6', expectedSalary: '55-70K',
    aiScore: 76, matchScore: 78, stage: 'screened',
    tags: ['算法', '推荐系统', 'ML'],
    avatar: 'var(--ds-text-2)', initials: '徐', ownerId: 'u-1', clientTag: 'PS', clientName: '字节跳动', position: '算法工程师',
    lastContact: '1 天前', active: true,
    rawResumeText: `示例候选人G
男, 1990 年 12 月出生
手机: 138****0000
邮箱: （略）
微信号: （略）
身份证: （略）

【教育经历】
2008-2012 北京大学 数学与应用数学 本科
2012-2015 中国科学院计算技术研究所 硕士 (机器学习方向)

【工作经历】
2015-2018 百度 P5 → P6 算法工程师
- 凤巢广告 CTR 预估模型 owner
- 推动深度学习在广告系统的落地 (DNN → Wide&Deep → DIN)

2018-至今 百度 P6 高级算法工程师
- 百度 App 推荐系统架构师
- 推动多目标学习在 Feed 流推荐
- 主导召回 → 粗排 → 精排 → 重排全链路升级

【技能】
Python, TensorFlow, PyTorch, Spark, Flink, SQL, 机器学习, 深度学习, 推荐系统, NLP

【项目经验】
1. 百度 App Feed: 6 亿用户, DAU 2 亿
2. 凤巢 CTR 预估: AUC 提升 5%
3. 多目标学习框架: 内部推广`,
  },
];


const MOCK_CLIENTS: Client[] = [
  { id: 'cl-1', name: '蚂蚁集团', industry: '互联网/金融', size: '5000+', funding: '战略投资', tag: 'KA', health: 'good', openPositions: 5, revenue: '¥680K', keyContact: '陈总监', lastContact: '2 小时前', initials: '蚂', avatar: 'var(--ds-text-2)' },
  { id: 'cl-2', name: '字节跳动', industry: '互联网/电商', size: '5000+', funding: '战略投资', tag: 'PS', health: 'good', openPositions: 3, revenue: '¥420K', keyContact: '王 HRD', lastContact: '1 天前', initials: '字', avatar: 'var(--ds-text-3)' },
  { id: 'cl-3', name: '小红书', industry: '内容/广告', size: '2000-5000', funding: 'Pre-IPO', tag: 'PS', health: 'poor', openPositions: 0, revenue: '¥180K', keyContact: '王 HRD', lastContact: '30 天前', initials: '小', avatar: 'var(--ds-text-1)' },
  { id: 'cl-4', name: '美团', industry: '本地生活', size: '5000+', funding: '港股', tag: 'PRO', health: 'good', openPositions: 2, revenue: '¥280K', keyContact: '王 PM', lastContact: '1 天前', initials: '美', avatar: 'var(--ds-text-2)' },
  { id: 'cl-5', name: '得物', industry: '电商', size: '1000-2000', funding: '美股', tag: 'MPC', health: 'fair', openPositions: 1, revenue: '¥120K', keyContact: '赵经理', lastContact: '3 天前', initials: '得', avatar: 'var(--ds-text-1)' },
  { id: 'cl-6', name: 'Shein', industry: '跨境电商', size: '5000+', funding: 'F 轮', tag: 'PRO', health: 'poor', openPositions: 0, revenue: '¥90K', keyContact: '钱总监', lastContact: '90 天前', initials: 'S', avatar: 'var(--ds-text-3)' },
];



const MOCK_PROJECTS: { id: string; title: string; client: string }[] = [
  { id: "proj-001", title: "蚂蚁集团 · 高级产品经理", client: "蚂蚁集团" },
  { id: "proj-002", title: "字节跳动 · 推荐算法专家", client: "字节跳动" },
  { id: "proj-003", title: "美团 · 后端架构师", client: "美团" },
  { id: "proj-004", title: "小红书 · 数据科学家", client: "小红书" },
  { id: "proj-005", title: "得物 · 前端架构师", client: "得物" },
];


export const AI_PERSONA = {
  name: '小有',
  brand: 'AI Hunter',
  greeting: '您好,我是小有,您的 AI 助理。可以问我任何事:找候选人、看业绩、生成报告、客户拓展、查风险...',
  // 2026-12-11: 示例里的具体人名/公司名也是"假数据"(看着像真客户), 换成通用表述
  examples: [
    '今天该联系哪些候选人?',
    '给这位候选人写一段推荐报告',
    '帮我拓一批目标行业的客户',
    '查一下团队的合规问题',
    '本周团队周报',
  ],
};


/** 生产环境: 一律空 (真实数据走数据库) */
export const CANDIDATES: Candidate[] = process.env.NODE_ENV === "production" ? [] : MOCK_CANDIDATES;

/** 生产环境: 一律空 (真实数据走数据库) */
export const CLIENTS: Client[] = process.env.NODE_ENV === "production" ? [] : MOCK_CLIENTS;

/** 生产环境: 一律空 (真实项目走数据库) */
export const PROJECTS: { id: string; title: string; client: string }[] =
  process.env.NODE_ENV === "production" ? [] : MOCK_PROJECTS;

