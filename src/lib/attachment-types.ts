// AI Hunter · 候选人附件类型 (v0.7.31 新增)
// 来源: OA 系统 (OA 系统 v16.19.0608) 9 种附件类型
// 用途: 简历页"画像匹配卡"上方的附件模块, 顾问上传/下载/替换/删除

// icon 字段存的是图标库的名字(不是 emoji), 渲染时用 <Icon name={...} />
export const ATTACHMENT_TYPES = {
  resume: { label: "简历原件", icon: "file", description: "候选人最新简历 PDF/DOCX" },
  recommendation: { label: "推荐报告", icon: "clipboard", description: "顾问向客户推荐候选人的报告" },
  "interview-report": { label: "面试评估报告", icon: "memo", description: "面试官面试后的评估总结" },
  "background-check": { label: "背景调查", icon: "search", description: "背调公司返回的调查报告" },
  "floating-report": { label: "Floating 报告", icon: "chart", description: "Floating 报告 (候选人画像深度分析)" },
  "degree-verification": { label: "学历验证", icon: "target", description: "学信网 / 第三方学历验证报告" },
  photo: { label: "照片", icon: "user", description: "候选人证件照 / 形象照" },
  "offer-letter": { label: "录用通知书", icon: "send", description: "客户发候选人的 Offer Letter" },
  "bank-statement": { label: "流水证明", icon: "money", description: "候选人薪资流水证明" },
  "phone-recording": { label: "电话录音", icon: "chat", description: "顾问跟候选人/客户的关键通话录音" },
} as const;

export type AttachmentType = keyof typeof ATTACHMENT_TYPES;

export const ATTACHMENT_TYPE_KEYS: AttachmentType[] = Object.keys(ATTACHMENT_TYPES) as AttachmentType[];

export function isAttachmentType(t: string): t is AttachmentType {
  return t in ATTACHMENT_TYPES;
}

export function getAttachmentTypeMeta(t: string) {
  return isAttachmentType(t) ? ATTACHMENT_TYPES[t] : { label: t, icon: "📎", description: "" };
}
