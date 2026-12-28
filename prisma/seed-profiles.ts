// 9 个预设人才画像模板 - 覆盖猎头公司最常见的 9 类岗位
// 每个包含: 自然语言原文(rawText) + LLM 提取的结构化画像(profile)
// 项目发布时,用户可选预设 → 1 秒应用,或基于预设微调

export interface ProfilePreset {
  id: string;
  name: string;
  category: "tech" | "product" | "design" | "bd" | "operations" | "fresh" | "general";
  description: string;
  rawText: string;  // 自然语言描述
  profile: Record<string, any>;  // 结构化画像
}

export const PROFILE_PRESETS: ProfilePreset[] = [
  // 1. 架构师 P7
  {
    id: "preset-arch-p7",
    name: "架构师 P7",
    category: "tech",
    description: "高级技术专家 / 架构师 - 互联网大厂背景,主导过亿级用户系统",
    rawText: "30-40岁,本科 985/211 以上,10+ 年互联网大厂背景,有亿级用户系统架构经验。掌握 Java/Go 任一主流语言 + 分布式/高并发/微服务。带过 5-15 人技术团队,有从 0 到 1 主导过核心系统的经验。沟通能力好,能跨部门推动。期望年包 80-150W,定位 P7/P8 高级技术专家。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 30,
        age_max: 40,
        education: ["985", "211", "本科", "硕士"],
        salary_min_wan: 80,
        salary_max_wan: 150,
        location: null,
      },
      experience: {
        min_years: 10,
        max_years: null,
        min_management_years: 2,
        min_team_size: 5,
        max_team_size: 15,
        industries: ["互联网"],
        company_tier: "大厂",
        business_focus: null,
        required_positions: ["架构师", "技术专家", "高级开发"],
      },
      traits: {
        thinking: ["系统思维", "技术深度"],
        communication: ["跨部门推动", "技术布道"],
        execution: ["主导从 0 到 1", "解决复杂技术问题"],
      },
      level: "P7 / P8 / 高级架构师",
      key_signals: [
        "亿级用户系统架构经验",
        "主导过核心系统从 0 到 1",
        "Java/Go 资深 + 分布式",
        "5-15 人团队管理",
      ],
      red_flags: ["频繁跳槽(平均 < 2 年)", "职业空窗期 > 6 个月"],
      summary: "高级架构师 - 大厂背景 + 亿级架构 + 团队管理 + 高薪",
    },
  },

  // 2. 后端 P6
  {
    id: "preset-backend-p6",
    name: "后端开发 P6",
    category: "tech",
    description: "中高级后端工程师 - 3-7 年经验,能独立负责模块",
    rawText: "25-32岁,本科及以上,3-7 年后端开发经验。掌握 Java/Go/Python 任一主流语言 + MySQL/Redis + 主流框架(SSM/Spring Cloud/Gin/Django)。有大厂或独角兽经验,能独立负责中等规模系统。有性能优化经验加分。期望年包 35-65W,定位 P6 中级工程师。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 25,
        age_max: 32,
        education: ["本科"],
        salary_min_wan: 35,
        salary_max_wan: 65,
        location: null,
      },
      experience: {
        min_years: 3,
        max_years: 7,
        min_management_years: null,
        min_team_size: null,
        max_team_size: null,
        industries: ["互联网", "SaaS"],
        company_tier: "大厂 | 独角兽",
        business_focus: null,
        required_positions: ["后端开发", "服务端开发", "Java 开发", "Go 开发"],
      },
      traits: {
        thinking: ["逻辑清晰", "工程能力"],
        communication: ["跨团队协作"],
        execution: ["独立负责模块", "性能优化"],
      },
      level: "P6 / 中级工程师",
      key_signals: [
        "大厂/独角兽 3-7 年经验",
        "独立负责过系统模块",
        "主流语言 + 主流框架",
      ],
      red_flags: ["频繁跳槽(平均 < 1.5 年)"],
      summary: "中级后端 - 3-7 年 + 大厂/独角兽 + 独立负责",
    },
  },

  // 3. 前端 P5
  {
    id: "preset-frontend-p5",
    name: "前端开发 P5",
    category: "tech",
    description: "初中级前端工程师 - 1-4 年经验,React/Vue 主流框架",
    rawText: "23-30岁,本科及以上,1-4 年前端开发经验。熟练 React 或 Vue 任一主流框架,了解 TypeScript/Webpack/Node 生态。有中后台或移动端 H5 经验。期望年包 25-45W,定位 P5 初中级工程师。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 23,
        age_max: 30,
        education: ["本科"],
        salary_min_wan: 25,
        salary_max_wan: 45,
        location: null,
      },
      experience: {
        min_years: 1,
        max_years: 4,
        min_management_years: null,
        min_team_size: null,
        max_team_size: null,
        industries: ["互联网", "电商", "SaaS"],
        company_tier: null,
        business_focus: null,
        required_positions: ["前端开发", "Web 前端", "H5 开发"],
      },
      traits: {
        thinking: ["学习能力强"],
        communication: ["团队协作"],
        execution: ["代码质量意识"],
      },
      level: "P5 / 初中级工程师",
      key_signals: [
        "React/Vue 主流框架熟练",
        "1-4 年项目经验",
        "TypeScript 加分",
      ],
      red_flags: ["频繁跳槽(平均 < 1 年)"],
      summary: "初中级前端 - 1-4 年 + 主流框架",
    },
  },

  // 4. 高级产品经理 (维护者原话)
  {
    id: "preset-pm-senior",
    name: "高级产品经理 / 产品组长",
    category: "product",
    description: "高级产品经理 - 5+ 年,带 5-10 人团队,大厂电商背景",
    rawText: "男,35岁以内,985/211 本科及以上学历,有 5-10 人以上团队管理能力,1-2 年管理经验,大厂电商公司背景,toC 端,前端为主,订单履约、用户增长、业务增长方向,头脑灵活,逻辑清晰,有解决和协调复杂性事务能力,年包 50W 内,定位高级产品经理/产品组长。",
    profile: {
      hard_constraints: {
        gender: "男",
        age_min: null,
        age_max: 35,
        education: ["985", "211", "本科", "硕士"],
        salary_max_wan: 50,
        location: null,
      },
      experience: {
        min_years: 5,
        max_years: null,
        min_management_years: 1,
        max_management_years: 2,
        min_team_size: 5,
        max_team_size: 10,
        industries: ["电商"],
        company_tier: "大厂",
        business_focus: ["toC", "前端", "订单履约", "用户增长", "业务增长"],
        required_positions: ["高级产品经理", "产品组长", "产品总监"],
      },
      traits: {
        thinking: ["逻辑清晰", "头脑灵活", "数据驱动"],
        communication: ["协调能力", "跨部门推动"],
        execution: ["解决复杂事务"],
      },
      level: "高级产品经理 / 产品组长",
      key_signals: [
        "大厂电商背景",
        "5-10 人团队管理",
        "toC + 用户增长方向",
        "1-2 年管理经验",
      ],
      red_flags: ["频繁跳槽(平均 < 1 年)", "管理经验不足"],
      summary: "高级 PM - 大厂电商 + 5-10 人管理 + toC 业务增长",
    },
  },

  // 5. UI/UX 设计师
  {
    id: "preset-ux-designer",
    name: "UI/UX 设计师",
    category: "design",
    description: "中高级 UI/UX 设计师 - 3-7 年,有完整产品设计经验",
    rawText: "24-32岁,本科及以上(设计/艺术/计算机相关专业优先),3-7 年 UI/UX 设计经验。熟练 Figma/Sketch,精通设计系统,有 toC 产品完整设计经验。最好有大厂背景或独角兽经验。期望年包 30-55W。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 24,
        age_max: 32,
        education: ["本科"],
        salary_min_wan: 30,
        salary_max_wan: 55,
        location: null,
      },
      experience: {
        min_years: 3,
        max_years: 7,
        min_management_years: null,
        min_team_size: null,
        max_team_size: null,
        industries: ["互联网", "电商", "SaaS"],
        company_tier: "大厂 | 独角兽",
        business_focus: ["toC"],
        required_positions: ["UI 设计师", "UX 设计师", "产品设计师"],
      },
      traits: {
        thinking: ["审美能力", "用户视角"],
        communication: ["理解业务", "推动设计落地"],
        execution: ["设计系统建设"],
      },
      level: "中级/高级设计师",
      key_signals: [
        "Figma/Sketch 熟练",
        "完整 toC 产品设计经验",
        "设计系统能力",
      ],
      red_flags: ["作品集质量差"],
      summary: "中高级 UI/UX - 3-7 年 + toC 产品 + 设计系统",
    },
  },

  // 6. BD 销售
  {
    id: "preset-bd-sales",
    name: "BD / 销售经理",
    category: "bd",
    description: "BD 销售经理 - 5+ 年 toB 销售经验,有客户资源",
    rawText: "28-40岁,本科及以上,5+ 年 toB 销售经验,有 SaaS / 企业服务 / 互联网行业客户资源。带过 5+ 人销售团队,完成过年度 500W+ 业绩。沟通能力极强,抗压。期望年包 40-80W + 提成。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 28,
        age_max: 40,
        education: ["本科"],
        salary_min_wan: 40,
        salary_max_wan: 80,
        location: null,
      },
      experience: {
        min_years: 5,
        max_years: null,
        min_management_years: null,
        min_team_size: 5,
        max_team_size: null,
        industries: ["SaaS", "企业服务", "互联网"],
        company_tier: null,
        business_focus: ["toB"],
        required_positions: ["BD 经理", "销售经理", "客户经理"],
      },
      traits: {
        thinking: ["客户洞察"],
        communication: ["极强沟通", "谈判能力"],
        execution: ["抗压能力", "目标导向"],
      },
      level: "BD 经理 / 销售经理",
      key_signals: [
        "toB 销售 5+ 年",
        "500W+ 业绩",
        "5+ 人团队管理",
        "客户资源",
      ],
      red_flags: ["业绩持续不达标", "频繁跳槽(平均 < 1.5 年)"],
      summary: "BD 销售 - toB 5+ 年 + 客户资源 + 团队管理",
    },
  },

  // 7. 校招通用
  {
    id: "preset-fresh-grad",
    name: "校招通用 (技术 / 产品)",
    category: "fresh",
    description: "应届生 - 985/211 本科以上,学习能力强,有实习经验",
    rawText: "21-25岁,985/211 本科及以上(硕士加分),计算机/电子/数学等相关专业优先。在校 GPA 3.5+ 或排名前 30%。有大厂实习经验(3 个月以上)加分。学习能力强,基础功扎实,有技术热情。期望年包 20-40W。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 21,
        age_max: 25,
        education: ["985", "211", "本科", "硕士"],
        salary_min_wan: 20,
        salary_max_wan: 40,
        location: null,
      },
      experience: {
        min_years: 0,
        max_years: 1,
        min_management_years: null,
        min_team_size: null,
        max_team_size: null,
        industries: ["互联网"],
        company_tier: "大厂",
        business_focus: null,
        required_positions: ["实习生", "校招生", "应届生"],
      },
      traits: {
        thinking: ["学习能力", "逻辑思维", "基础功"],
        communication: ["团队协作"],
        execution: ["执行力", "技术热情"],
      },
      level: "P4 / 校招",
      key_signals: [
        "985/211 本科",
        "GPA 3.5+ / 排名前 30%",
        "大厂实习 3+ 月",
        "开源贡献 / 竞赛获奖",
      ],
      red_flags: ["GPA < 3.0", "无任何实习或项目经验"],
      summary: "应届生 - 985/211 + GPA + 大厂实习",
    },
  },

  // 8. 管培生
  {
    id: "preset-mgmt-trainee",
    name: "管培生 (综合方向)",
    category: "fresh",
    description: "管培生 - 985/211 硕士,综合素质强,轮岗方向",
    rawText: "22-26岁,985/211 硕士优先(本科 985 也可),专业不限。有学生干部经验或大型社团 leader 经验。综合素质强,沟通表达好,有领导力潜质。可塑性强,愿意从基层轮岗做起。期望年包 25-45W。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 22,
        age_max: 26,
        education: ["985", "211", "硕士"],
        salary_min_wan: 25,
        salary_max_wan: 45,
        location: null,
      },
      experience: {
        min_years: 0,
        max_years: 1,
        min_management_years: null,
        min_team_size: null,
        max_team_size: null,
        industries: [],
        company_tier: "大厂",
        business_focus: null,
        required_positions: ["管培生", "储备干部"],
      },
      traits: {
        thinking: ["综合素质", "快速学习"],
        communication: ["沟通表达", "公众演讲"],
        execution: ["领导力潜质", "可塑性强"],
      },
      level: "管培生",
      key_signals: [
        "985/211 硕士",
        "学生干部 / 社团 leader",
        "综合素质突出",
        "愿意轮岗",
      ],
      red_flags: ["无任何 leadership 经验"],
      summary: "管培生 - 985/211 硕士 + 学生干部 + 综合素质",
    },
  },

  // 9. 运营经理
  {
    id: "preset-ops-manager",
    name: "运营经理",
    category: "operations",
    description: "运营经理 - 3-7 年 toC 运营经验,有用户/内容/活动运营背景",
    rawText: "26-35岁,本科及以上,3-7 年互联网 toC 运营经验。精通用户运营 / 内容运营 / 活动运营中至少一项。有大厂或独角兽经验,带过 3+ 人小团队。数据敏感,擅长 AB 测试和增长黑客。期望年包 30-60W。",
    profile: {
      hard_constraints: {
        gender: "不限",
        age_min: 26,
        age_max: 35,
        education: ["本科"],
        salary_min_wan: 30,
        salary_max_wan: 60,
        location: null,
      },
      experience: {
        min_years: 3,
        max_years: 7,
        min_management_years: 1,
        min_team_size: 3,
        max_team_size: null,
        industries: ["互联网", "电商", "内容"],
        company_tier: "大厂 | 独角兽",
        business_focus: ["toC", "用户增长", "内容运营"],
        required_positions: ["运营经理", "用户运营", "内容运营", "活动运营"],
      },
      traits: {
        thinking: ["数据敏感", "AB 测试思维"],
        communication: ["跨部门协调"],
        execution: ["增长黑客", "执行到位"],
      },
      level: "运营经理",
      key_signals: [
        "toC 运营 3-7 年",
        "用户/内容/活动运营深度经验",
        "3+ 人团队管理",
        "数据驱动",
      ],
      red_flags: ["无具体运营成果案例"],
      summary: "运营经理 - toC 3-7 年 + 用户/内容/活动 + 3+ 人团队",
    },
  },
];

// =========================================================
// 快速应用预设 → 自然语言原文(显示给用户)
// =========================================================
export function getPresetRawText(presetId: string): string | null {
  const preset = PROFILE_PRESETS.find((p) => p.id === presetId);
  return preset?.rawText || null;
}

// 9 个分类快捷选择
export const PROFILE_CATEGORIES = [
  { id: "tech", name: "技术岗", icon: "💻" },
  { id: "product", name: "产品岗", icon: "📊" },
  { id: "design", name: "设计岗", icon: "🎨" },
  { id: "bd", name: "BD / 销售", icon: "🤝" },
  { id: "operations", name: "运营岗", icon: "📈" },
  { id: "fresh", name: "校招 / 管培", icon: "🎓" },
];
