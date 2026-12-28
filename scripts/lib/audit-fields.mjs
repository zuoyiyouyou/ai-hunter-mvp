// 字段普查登记表 (2026-11-30 第十五轮从脚本里抽出来)
//
// 抽出来的理由: 这张表需要被测试断言"登记的列在 schema 里都还存在" ——
// schema 改名/删列时, 普查表会静默失效 (第十二轮就靠手工维护, 没人保证同步)。
// 抽成模块后, 测试可以直接 import 它做对账。

// expect 含义 (2026-11-29 第十二轮定义):
//   "array" = 读取方只认 JSON 数组, 出现自由文本/对象就读不出来 → 重点监控
//   "list"  = 读取方已收敛到 parseStringList, 数组/对象/自由文本都能读 → 不算问题
//   "object"= 读取方只认 JSON 对象
export const AUDIT_FIELDS = [
  { col: "skills", expect: "list", readers: "parseStringList (第九轮统一)" },
  { col: "techStack", expect: "list", readers: "parseStringList / toList / splitCount" },
  { col: "languages", expect: "list", readers: "multiValue 写入, 少量读取" },
  { col: "certifications", expect: "list", readers: "multiValue 写入, research 里当文本" },
  { col: "projectExperiences", expect: "array", readers: "syncResumeSections → 项目子表 (parseJsonArray, 只认数组)" },
  { col: "workExperiences", expect: "array", readers: "syncResumeSections → 工作子表 (只认数组)" },
  { col: "education", expect: "list", readers: "syncResumeSections (数组 + 自由文本兜底, 第十二轮)" },
  { col: "careerTimeline", expect: "array", readers: "目前无消费方 (死列)" },
  { col: "careerGaps", expect: "list", readers: "readCareerGaps (第十一轮, 区分结构化与文本)" },
  { col: "managementExp", expect: "object", readers: "画像团队管理 (JSON.parse)" },
  { col: "industryExp", expect: "list", readers: "match/score/mcp → parseStringList (第十二轮统一)" },
  { col: "companyTierHistory", expect: "list", readers: "match/score/mcp → parseStringList" },
  { col: "businessFocus", expect: "list", readers: "match/score/mcp → parseStringList" },
  { col: "softSkillsSignals", expect: "list", readers: "画像协作能力 toList / parseStringList" },
  { col: "potentialSignals", expect: "list", readers: "画像创新潜力 toList / parseStringList" },
  { col: "redFlagSignals", expect: "list", readers: "画像红线检查 toList / parseStringList" },
  { col: "tags", expect: "list", readers: "批量打标签 / 导出 / 列表页 (第十五轮统一到 parseStringList)" },
];
