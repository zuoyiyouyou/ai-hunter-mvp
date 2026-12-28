// 低引用字段登记表 (2026-11-30 第十七轮)
//
// 静态引用计数会有误报: 列名被写成裸键 (`where: { col: x }`)、或前端用局部 state 变量读写,
// 都不会出现 `.<列名>`。所以"引用 ≤1"只是"值得看一眼", 不是"可以删"。
//
// 这张表记录**看过之后的决定**, 让审计脚本只对"没看过"的列告警。
// decision:
//   keep       - 确认为正常使用 (误报)
//   visible    - 只写不读, 已接入展示
//   pending    - 只写不读或完全未用, 处理方式待定 (通常卡在迁移)
//   drop-later - 确认可删, 等下一次 schema 迁移批次

export const FIELD_DECISIONS = {
  "Candidate.careerTimeline": {
    decision: "pending",
    reason:
      "解析器与入库都产出, 但全链路无读取方。接进画像需要先定'事件流'与'工作经历'的权威顺序 (两者会打架), 暂留列",
  },
  "Candidate.mergedFromCandidateId": {
    decision: "visible",
    reason: "keep-both 去重时写入, 原先只写不读; 2026-11-30 起在候选人详情页显示'由重复导入合并产生'",
  },
  "Candidate.dedupedAt": {
    decision: "visible",
    reason: "与 mergedFromCandidateId 成对写入; 详情页一并展示合并时间",
  },
  "Assessment.experienceScoreV2": {
    decision: "drop-later",
    reason: "全仓库零引用 (无写无读), 早期评分体系残留; 需随一次 schema 迁移删除, 部署脚本不跑迁移故本轮不动",
  },
  "Offer.invoiceId": {
    decision: "pending",
    reason: "开票时写入 (advisor/invoices), 但没有任何地方读回来看'这条 Offer 是否已开票'; 状态字段 status=invoiced 承担了这个职责, 两者重复",
  },
  "Client.invoiceTitle": {
    decision: "keep",
    reason: "仅用于搜索接口 (api/search) 的 contains 查询与结果字段, 前端不展示; 属正常使用",
  },
  "Project.clientContact": {
    decision: "keep",
    reason: "项目新建页用局部 state 读写 (setClientContact), 点号引用只在 route 的 select 里; 属误报",
  },
  "Project.exclusivity": {
    decision: "keep",
    reason: "同上, 用局部 state (setExclusivity)",
  },
  "Project.companySize": {
    decision: "keep",
    reason: "同上, 用局部 state (setCompanySize)",
  },
  "Project.urgentReason": {
    decision: "keep",
    reason: "同上, 用局部 state (setUrgentReason)",
  },
  "Assessment.traitScore": {
    decision: "keep",
    reason: "画像职业特质维度读它 (只有画像一处), 单引用但确属读取侧",
  },
};
