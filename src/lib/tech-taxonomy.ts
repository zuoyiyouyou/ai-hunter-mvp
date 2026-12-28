// AI Hunter · 人才画像 v3 · 细分赛道技能标签库 (2026-11-27)
//
// 设计目标 (对应维护者「高新技术产业岗位特点」要求):
//   1. **细分赛道差异化** — 不同赛道(人工智能/新材料/半导体/新能源/生物医药/智能制造)
//      用各自的技能词表打分, 不共用一套通用标签
//   2. **分层标签** — 每个赛道分 core(核心必备) / bonus(加分项) 两层,
//      核心命中率决定专业能力分, 加分项只做标签呈现
//   3. **同义词归一** — 简历里 "PyTorch/Torch/pytorch 2.0" 归一到同一标签,
//      避免同一能力被重复计数或被漏计
//   4. **纯函数 + 零依赖** — 不读 db / 不调 LLM, 可单测, 客户端也安全
//
// 关联:
//   - src/lib/talent-profile.ts: 消费本文件做专业能力维度打分
//   - src/lib/profile-presets.ts: 岗位画像预设 (本文件是"人"的标签, 那边是"岗"的要求)
//
// 维护约定: 新增赛道时同步补 CORE/BONUS 与 TRACK_KEYWORDS, 并补 tests/talent-profile.test.mjs 用例

/** 技能标签层级 */
export type SkillTier = "core" | "bonus";

/** 赛道 id */
export type TrackId =
  | "ai"
  | "software"
  | "new-material"
  | "semiconductor"
  | "new-energy"
  | "bio-med"
  | "smart-manufacturing"
  /** 2026-11-29 新增: C++ 几何内核 / 三维图形 / CAD 二次开发方向 */
  | "industrial-software"
  /**
   * 2026-12-01 第四十七轮新增: 通用职能赛道。
   * 前八个赛道都是研发岗, 跨行业简历 (销售/财务/HR/设计/采购) 进画像后无法判定赛道,
   * 技能覆盖与赛道迁移直接判缺失 —— 对猎头场景等于放弃一半简历的专业能力判断。
   */
  | "sales-marketing"
  | "finance-accounting"
  | "human-resources"
  | "design-creative"
  | "supply-chain"
  /**
   * 2026-12-14 新增 (维护者: 「细分赛道不完善, 可以按照系统中已有客户和项目, 逐渐完善」)。
   *
   * 依据是库里真实数据, 不是为了凑数:
   *   - 生产上**唯一的项目**就是「总裁办主任」, 此前被判进「供应链与采购」
   *     (只因为 JD 里「经营计划」含「计划」二字命中了供应链关键词)。
   *     这个岗位、以及库里的「行政」候选人, 在此之前**没有任何赛道可落**。
   *   - 「直播运营 / 本地生活主播 / 电商客服」类候选人在库里也有多份,
   *     此前分别被误判成供应链、设计与创意、人力资源。
   */
  | "general-management"
  | "ecommerce-ops";

export interface TrackSkill {
  /** 展示用规范名 */
  name: string;
  /** 层级 */
  tier: SkillTier;
  /** 同义词 / 变体 (小写比较) */
  aliases: string[];
}

/**
 * 赛道内的技能子域。
 *
 * 背景 (2026-11-27 实测): 「软件与互联网」赛道的核心技能清单整体偏后端
 * (Java/Go/微服务/分库分表…), 一个纯前端架构师最多命中 1-2 项, 核心命中率被打到 10%,
 * 技能覆盖只有 53 分 —— 相当于用后端 JD 去考核前端候选人, 属于口径错误。
 *
 * 方案: 把赛道拆成若干方向, 每个方向只拿自己那份核心技能算覆盖率, 取**最佳方向**。
 * 语义上等价于"相对该候选人所在岗位方向, 他还缺什么", 而不是"相对整个赛道他还缺什么"。
 */
export interface TrackLane {
  id: string;
  label: string;
  /** 该方向的核心技能 (必须是本赛道 skills 里 tier=core 的 name) */
  core: string[];
}

export interface Track {
  id: TrackId;
  label: string;
  /** 赛道判定关键词 (岗位名/公司业务/项目描述命中即算该赛道倾向) */
  keywords: string[];
  /** 对口专业关键词 */
  majors: string[];
  skills: TrackSkill[];
  /** 技能方向 (可选; 有则技能覆盖率按最佳方向计算) */
  lanes?: TrackLane[];
}

/** 技能 + 赛道 命中结果 */
export interface TrackHit {
  trackId: TrackId;
  label: string;
  /** 命中的核心技能规范名 (来自全部文本) */
  coreHits: string[];
  /**
   * 命中的核心技能中, **出现在候选人自述技能/技术栈里**的那些。
   *
   * 2026-11-27 新增。全文本命中会把"简历某处提过"当成"本人会":
   * 实测 HRBP 简历里写"按教程复现微调、API调用", 就把「大模型微调」算成了核心技能,
   * 加上"多模态"共 2 项, 直接凑够判定门槛。自述技能才是可靠依据。
   */
  declaredHits: string[];
  /** 命中的加分技能规范名 */
  bonusHits: string[];
  /** 核心技能命中率 0-1
   *  (有 lanes 时为**最佳方向**的命中率, 否则为全赛道命中率; 全赛道口径见 rawCoreRate) */
  coreRate: number;
  /** 全赛道核心命中率 0-1 (不受 lanes 影响, 用于横向比较) */
  rawCoreRate: number;
  /** 命中的最佳技能方向 (仅当赛道定义了 lanes) */
  lane?: { id: string; label: string; rate: number; hits: string[]; total: number };
  /** 赛道倾向强度 0-1 (关键词+技能综合) */
  affinity: number;
}

// ============== 赛道定义 ==============

export const TRACKS: Track[] = [
  {
    id: "ai",
    label: "人工智能",
    keywords: [
      "人工智能", "机器学习", "深度学习", "算法", "大模型", "llm", "aigc", "nlp",
      "计算机视觉", "推荐系统", "多模态", "agent", "推理", "模型训练",
    ],
    majors: ["计算机", "人工智能", "自动化", "数学", "统计学", "电子信息", "软件工程"],
    skills: [
      { name: "Python", tier: "core", aliases: ["python", "py3", "python3"] },
      { name: "PyTorch", tier: "core", aliases: ["pytorch", "torch", "pytorch2"] },
      { name: "TensorFlow", tier: "core", aliases: ["tensorflow", "tf2", "tf"] },
      { name: "Transformer", tier: "core", aliases: ["transformer", "attention", "bert", "gpt"] },
      { name: "大模型微调", tier: "core", aliases: ["lora", "sft", "rlhf", "模型微调", "指令微调", "finetune", "peft"] },
      { name: "分布式训练", tier: "core", aliases: ["deepspeed", "megatron", "分布式训练", "多卡", "fsdp"] },
      { name: "推理优化", tier: "core", aliases: ["vllm", "tensorrt", "模型量化", "gguf", "推理加速", "onnx"] },
      // 2026-11-27 新增: 原核心词表只有"训练侧", 缺整个"应用侧" ——
      // 实测 Agent 架构师 / RPA+AI 实施 / AI 工业软件负责人 都只能命中 Python 1 项,
      // 被判定为未匹配赛道。大模型应用已经是独立岗位族, 必须单独覆盖。
      { name: "RAG", tier: "core", aliases: ["rag", "检索增强", "知识库问答"] },
      { name: "多模态", tier: "core", aliases: ["多模态", "vlm", "clip", "diffusion", "扩散模型"] },
      {
        name: "Agent 编排",
        tier: "core",
        aliases: ["langchain", "langgraph", "dify", "n8n", "mcp", "a2a", "autogen", "crewai",
          "agent编排", "智能体编排", "ai agent", "智能体开发", "工作流编排"],
      },
      { name: "Prompt 工程", tier: "core", aliases: ["prompt工程", "prompt engineering", "提示词工程", "提示词"] },
      { name: "向量检索", tier: "core", aliases: ["向量检索", "向量数据库", "embedding", "milvus", "faiss", "pgvector", "chroma"] },
      { name: "CUDA", tier: "bonus", aliases: ["cuda", "cuda编程", "triton kernel"] },
      { name: "推荐/搜索", tier: "bonus", aliases: ["推荐系统", "召回排序", "ctr", "搜索算法"] },
      { name: "MLOps", tier: "bonus", aliases: ["mlops", "kubeflow", "mlflow", "模型部署平台"] },
    ],
    // 方向: 训练侧与应用侧的核心要求完全不同, 覆盖率按最佳方向算
    lanes: [
      {
        id: "llm-train",
        label: "模型训练/推理",
        core: ["Python", "PyTorch", "TensorFlow", "Transformer", "大模型微调", "分布式训练", "推理优化"],
      },
      {
        id: "llm-app",
        label: "大模型应用/Agent",
        core: ["Python", "RAG", "多模态", "Agent 编排", "Prompt 工程", "向量检索"],
      },
    ],
  },
  {
    // 软件与互联网: 必须有这条赛道, 否则通用研发简历会被误判到硬件赛道
    // (2026-11-27 实测: "前端架构师" 因简历里的"组件"被错判为新能源)
    id: "software",
    label: "软件与互联网",
    keywords: [
      "前端", "后端", "全栈", "java", "golang", "spring", "微服务", "分布式", "高并发",
      "react", "vue", "node", "中台", "架构师", "测试开发", "运维开发", "服务端",
    ],
    majors: ["计算机", "软件工程", "电子信息", "信息管理", "数学", "通信"],
    skills: [
      { name: "Java", tier: "core", aliases: ["java", "jdk", "jvm", "spring boot"] },
      { name: "Go", tier: "core", aliases: ["golang", "go语言", "go 语言"] },
      { name: "前端框架", tier: "core", aliases: ["react", "vue", "angular", "next.js", "nuxt", "svelte"] },
      // 2026-11-27 新增: 前端核心技能此前全部缺失, 导致前端候选人技能覆盖被误判为 10%
      { name: "TypeScript", tier: "core", aliases: ["typescript", "类型体操"] },
      { name: "工程化构建", tier: "core", aliases: ["webpack", "vite", "rollup", "babel", "esbuild", "前端工程化", "构建优化", "monorepo"] },
      { name: "前端性能优化", tier: "core", aliases: ["首屏", "服务端渲染", "ssr", "lighthouse", "懒加载", "前端性能", "core web vitals"] },
      { name: "Node 服务", tier: "core", aliases: ["node.js", "nodejs", "node", "express", "koa", "nestjs", "bff"] },
      { name: "跨端/小程序", tier: "core", aliases: ["小程序", "uni-app", "taro", "hybrid", "跨端", "flutter", "react native"] },
      { name: "后端框架", tier: "core", aliases: ["spring cloud", "springboot", "django", "gin", "ktor"] },
      { name: "数据库", tier: "core", aliases: ["mysql", "postgresql", "oracle", "mongodb", "tidb"] },
      { name: "缓存/消息", tier: "core", aliases: ["redis", "kafka", "rabbitmq", "rocketmq"] },
      { name: "微服务", tier: "core", aliases: ["微服务", "服务治理", "dubbo", "注册中心"] },
      { name: "容器/编排", tier: "core", aliases: ["docker", "kubernetes", "k8s", "容器化"] },
      { name: "分布式架构", tier: "core", aliases: ["分布式", "高并发", "高可用", "分库分表"] },
      { name: "Python", tier: "core", aliases: ["python", "py3", "python3"] },
      { name: "性能优化", tier: "bonus", aliases: ["性能优化", "压测", "全链路", "灰度发布"] },
      { name: "CI/CD", tier: "bonus", aliases: ["ci/cd", "jenkins", "devops", "gitlab ci"] },
      { name: "大数据", tier: "bonus", aliases: ["hadoop", "spark", "flink", "数仓", "hive"] },
      { name: "移动端", tier: "bonus", aliases: ["android", "ios"] },
      { name: "前端可视化", tier: "bonus", aliases: ["webgl", "three.js", "echarts", "d3", "可视化"] },
      { name: "低代码/中台", tier: "bonus", aliases: ["低代码", "low-code", "物料库", "设计系统"] },
    ],
    // 技能方向: 覆盖率按最佳方向算, 避免用后端 JD 考核前端候选人
    lanes: [
      {
        id: "frontend",
        label: "前端/客户端",
        core: ["前端框架", "TypeScript", "工程化构建", "前端性能优化", "跨端/小程序", "Node 服务"],
      },
      {
        id: "backend",
        label: "后端/服务端",
        core: ["Java", "Go", "后端框架", "数据库", "缓存/消息", "微服务", "分布式架构", "容器/编排"],
      },
      {
        id: "data",
        label: "数据/大数据",
        core: ["数据库", "分布式架构", "缓存/消息", "Python", "Go"],
      },
      {
        id: "devops",
        label: "基础设施/运维",
        core: ["容器/编排", "分布式架构", "缓存/消息", "Python", "Go"],
      },
    ],
  },
  {
    id: "new-material",
    label: "新材料",
    keywords: [
      "新材料", "材料", "正极", "负极", "隔膜", "电解液", "涂层", "薄膜", "陶瓷",
      "合金", "复合材料", "高分子", "碳纤维", "石墨烯", "粉体", "烧结",
    ],
    majors: ["材料", "材料科学", "材料工程", "高分子", "化学", "化工", "物理", "冶金"],
    skills: [
      { name: "材料表征", tier: "core", aliases: ["sem", "tem", "xrd", "xps", "dsc", "表征", "电镜"] },
      { name: "材料合成", tier: "core", aliases: ["合成", "制备", "sol-gel", "溶胶凝胶", "固相法", "水热"] },
      { name: "配方开发", tier: "core", aliases: ["配方", "formulation", "浆料", "配料"] },
      { name: "失效分析", tier: "core", aliases: ["失效分析", "fmea", "寿命测试"] },
      { name: "工艺放大", tier: "core", aliases: ["中试", "量产导入", "试产"] },
      { name: "电池材料", tier: "bonus", aliases: ["正极", "负极", "隔膜", "电解液", "磷酸铁锂", "三元"] },
      { name: "高分子改性", tier: "bonus", aliases: ["改性", "增韧", "共混", "聚合"] },
      { name: "镀膜/涂层", tier: "bonus", aliases: ["镀膜", "cvd", "pvd", "溅射", "涂层"] },
      { name: "仿真模拟", tier: "bonus", aliases: ["第一性原理", "dft", "分子动力学", "material studio", "comsol"] },
    ],
  },
  {
    id: "semiconductor",
    label: "半导体",
    keywords: [
      "半导体", "芯片", "集成电路", "晶圆", "封测", "光刻", "刻蚀", "cmp",
      "pcb", "hdi", "封装测试", "sip", "功率器件", "igbt", "mosfet",
    ],
    majors: ["微电子", "集成电路", "电子科学", "电子信息", "物理", "材料", "光电"],
    skills: [
      { name: "版图/电路设计", tier: "core", aliases: ["版图", "cadence", "virtuoso", "模拟电路", "数字电路", "rtl"] },
      // 裸 "fpga" 不算芯片设计: 实测有人写"用 FPGA 加速 CFD 解算器"就被判成半导体核心命中。
      // 只有出现设计类表述才算。
      { name: "Verilog/FPGA", tier: "core", aliases: ["verilog", "vhdl", "systemverilog", "fpga开发", "fpga设计", "逻辑设计"] },
      { name: "工艺制程", tier: "core", aliases: ["制程", "工艺整合", "pie", "光刻", "刻蚀", "薄膜沉积", "cmp"] },
      { name: "封装测试", tier: "core", aliases: ["封装测试", "先进封装", "封测", "bumping", "wire bond", "sip", "hdi"] },
      { name: "良率分析", tier: "core", aliases: ["良率", "yield", "spc", "缺陷分析"] },
      { name: "器件仿真", tier: "bonus", aliases: ["tcad", "sentaurus", "hspice", "silvaco"] },
      { name: "DFT/可测性", tier: "bonus", aliases: ["dft", "atpg", "bist", "scan chain"] },
      { name: "EDA 工具", tier: "bonus", aliases: ["eda", "synopsys", "mentor", "calibre"] },
    ],
  },
  {
    id: "new-energy",
    label: "新能源",
    keywords: [
      "新能源", "光伏", "储能", "锂电", "电池", "逆变器", "风电", "氢能", "充电桩",
      "bms", "pcs", "光伏组件", "电芯",
    ],
    majors: ["电气", "能源", "材料", "化学", "自动化", "电力电子"],
    skills: [
      { name: "电力电子", tier: "core", aliases: ["电力电子", "逆变", "dcdc", "acdc", "变流", "pcs"] },
      { name: "BMS", tier: "core", aliases: ["bms", "电池管理", "soc", "soh"] },
      { name: "电芯开发", tier: "core", aliases: ["电芯", "cell", "叠片", "卷绕", "注液"] },
      { name: "储能系统", tier: "core", aliases: ["储能", "微网", "光储"] },
      { name: "光伏组件", tier: "core", aliases: ["光伏组件", "电池片", "topcon", "hjt", "光伏"] },
      { name: "热管理", tier: "bonus", aliases: ["热管理", "液冷", "风冷", "热仿真"] },
      { name: "并网/认证", tier: "bonus", aliases: ["并网", "ul", "ce认证", "iec"] },
    ],
  },
  {
    id: "bio-med",
    label: "生物医药",
    keywords: [
      "生物医药", "创新药", "生物药", "医疗器械", "ivd", "试剂", "临床", "药物",
      "抗体", "疫苗", "细胞治疗", "基因", "cro", "cdmo",
    ],
    majors: ["生物", "生物技术", "药学", "医学", "生物医学工程", "化学", "临床医学"],
    skills: [
      { name: "药物研发", tier: "core", aliases: ["药物设计", "先导化合物", "药代", "pkpd", "成药性"] },
      { name: "细胞/分子实验", tier: "core", aliases: ["细胞培养", "pcr", "western", "elisa", "流式"] },
      { name: "临床研究", tier: "core", aliases: ["临床", "gcp", "cro", "受试者", "方案设计"] },
      { name: "法规注册", tier: "core", aliases: ["nmpa", "fda", "注册", "ce认证", "体系考核"] },
      { name: "GMP", tier: "core", aliases: ["gmp", "洁净车间", "工艺验证", "cqv"] },
      { name: "生物信息", tier: "bonus", aliases: ["生信", "bioinformatics", "测序分析", "r语言"] },
      { name: "医疗器械研发", tier: "bonus", aliases: ["医疗器械", "结构设计", "无菌", "生物学评价"] },
    ],
  },
  {
    id: "smart-manufacturing",
    label: "智能制造",
    keywords: [
      "智能制造", "工业互联网", "自动化产线", "机器人", "数控", "plc", "mes",
      "数字孪生", "精益生产", "工艺工程", "产线改造",
    ],
    majors: ["机械", "自动化", "电气", "工业工程", "控制", "机电"],
    skills: [
      { name: "PLC/工控", tier: "core", aliases: ["plc", "西门子", "三菱", "倍福", "scada"] },
      { name: "MES/数字化", tier: "core", aliases: ["mes", "制造执行", "wms", "数字化车间"] },
      { name: "工艺工程", tier: "core", aliases: ["工艺工程", "工艺改善", "工艺文件", "节拍", "工装夹具"] },
      { name: "精益改善", tier: "core", aliases: ["精益生产", "六西格玛", "六σ", "tpm", "5s管理", "oee"] },
      { name: "机器人集成", tier: "bonus", aliases: ["机器人", "abb", "kuka", "fanuc", "视觉引导"] },
      { name: "数字孪生", tier: "bonus", aliases: ["数字孪生", "仿真", "plant simulation", "anylogic"] },
    ],
  },
  // 2026-11-29 新增。依据: 批次 3 的 48 份研发架构师简历里, **11 人 (23%) 匹配不到任何赛道**,
  // 全部是 C++ 几何内核 / 三维图形 / CAD 二次开发方向的工程师
  // (OpenCASCADE、Parasolid、ACIS、OSG、VTK、OpenGL、Qt、Rhino/Grasshopper、Revit 二次开发…)。
  // 词表原有的 7 个赛道一个都盖不住这个群体, 后果不只是标签缺失:
  //   - 技术深度、技能覆盖两个子指标直接判为"不适用" → 专业能力维度只剩两个子指标在撑
  //   - 岗位适配引擎的赛道项(权重 0.2)拿不到分
  //   - 人才搜索按赛道筛人时, 这 11 个人等于不存在
  // 这个方向在深圳属于供给稀缺、单价高的一类 (工业软件国产替代), 词表缺它代价很大。
  {
    id: "industrial-software",
    label: "工业软件与图形算法",
    keywords: [
      "工业软件", "图形算法", "图形学", "几何内核", "计算几何", "三维引擎", "渲染",
      "cad", "cae", "cam", "bim", "建模软件", "三维建模", "数字孪生", "仿真软件", "国产替代",
    ],
    majors: ["计算机", "软件工程", "计算机图形学", "数学", "应用数学", "力学", "机械", "测绘"],
    skills: [
      {
        name: "C++ 工程",
        tier: "core",
        aliases: ["c++", "cpp", "c++11", "c++14", "c++17", "c++20", "stl", "boost", "c++基础"],
      },
      {
        name: "几何内核",
        tier: "core",
        aliases: ["opencascade", "occ", "parasolid", "acis", "cgal", "几何内核", "几何建模", "几何算法", "ooc"],
      },
      {
        name: "三维图形渲染",
        tier: "core",
        aliases: ["opengl", "vulkan", "directx", "osg", "osgearth", "vtk", "coin3d", "渲染管线", "pbr", "三维渲染", "着色器"],
      },
      {
        name: "CAD/CAE 二次开发",
        tier: "core",
        aliases: ["cad", "autocad", "revit", "rhino", "grasshoppper", "grasshopper", "tekla", "pkpm", "yjk", "3d3s", "二次开发", "工业软件"],
      },
      {
        name: "计算几何算法",
        tier: "core",
        aliases: ["计算几何", "网格处理", "拓扑重建", "参数化建模", "约束求解", "曲面重建", "布尔运算", "delaunay", "几何求交", "点云"],
      },
      {
        name: "Qt/桌面客户端",
        tier: "core",
        aliases: ["qt", "mfc", "duilib", "桌面客户端", "windows桌面开发"],
      },
      { name: "BIM/模型格式", tier: "core", aliases: ["bim", "ifc", "step", "stp", "iges", "fbx", "rvt", "gltf", "iso-10303"] },
      { name: "三维引擎", tier: "core", aliases: ["unreal", "ue4", "ue5", "unity", "u3d", "cryengine", "godot", "引擎架构"] },
      { name: "高性能计算", tier: "bonus", aliases: ["多线程", "并行计算", "simd", "cuda", "openmp", "mpi", "epoll", "性能调优", "内存优化"] },
      { name: "嵌入式/实时", tier: "bonus", aliases: ["stm32", "freertos", "rtos", "i2c", "spi", "uart", "嵌入式软件"] },
      {
        name: "数值优化",
        tier: "bonus",
        aliases: ["遗传算法", "粒子群", "强化学习", "最小二乘", "非线性优化", "数值计算", "矩阵运算", "运动学逆解", "有限元"],
      },
    ],
    // 方向拆分: 纯渲染/引擎与纯 CAD 内核的技能栈差别很大, 用整体覆盖率会互相打压
    lanes: [
      { id: "geometry", label: "几何内核", core: ["C++ 工程", "几何内核", "计算几何算法", "Qt/桌面客户端"] },
      { id: "graphics", label: "图形渲染", core: ["C++ 工程", "三维图形渲染", "三维引擎", "计算几何算法"] },
      { id: "cad-app", label: "CAD/BIM 应用", core: ["C++ 工程", "CAD/CAE 二次开发", "Qt/桌面客户端", "BIM/模型格式"] },
    ],
  },

  // ============ 通用职能赛道 (2026-12-01 第四十七轮) ============
  //
  // 为什么加: 前八个赛道全是技术岗。第 4 批 60 份真实简历 (销售/财务/HR/设计/采购/给排水…)
  // 进画像后 skill_coverage 只有 32% 命中、mobility 只有 7 人命中,
  // 因为"没有赛道可判" —— 这不是候选人的问题, 是词表的覆盖问题。
  // 一个猎头公司每天在招的岗位不可能只有研发; 只认技术赛道, 等于对半数简历放弃专业能力判断。
  //
  // 加词表的原则不变: core 是"干这一行必须具备的", bonus 只做加分;
  // 判定门槛也复用 primaryTrack 的双闸 (自述 ≥1 项 + 文本共 ≥2 项), 宁可不判也不误判。
  {
    id: "sales-marketing",
    label: "销售与市场",
    keywords: ["销售", "市场", "营销", "客户经理", "商务拓展", "bd", "大客户", "品牌", "渠道", "电销", "地推"],
    majors: ["市场营销", "工商管理", "国际经济与贸易", "广告学", "传播学", "商务英语"],
    skills: [
      { name: "客户开发", tier: "core", aliases: ["客户开发", "新客户开发", "拓客", "陌拜", "客户拜访", "开发客户", "电话销售", "cold call"] },
      { name: "大客户销售", tier: "core", aliases: ["大客户", "ka", "key account", "重点客户", "战略客户", "大客户销售"] },
      { name: "渠道管理", tier: "core", aliases: ["渠道", "经销商", "代理商", "分销", "渠道管理", "渠道拓展"] },
      { name: "商务谈判", tier: "core", aliases: ["商务谈判", "价格谈判", "议价", "报价", "合同条款", "投标报价"] },
      { name: "招投标", tier: "core", aliases: ["招投标", "投标", "标书", "招标", "政府采购", "围标"] },
      { name: "销售预测", tier: "core", aliases: ["销售预测", "销售漏斗", "漏斗管理", "forecast", "业绩预测", "pipeline"] },
      { name: "CRM", tier: "core", aliases: ["crm", "salesforce", "销售管理系统", "客户管理系统", "纷享销客", "销售易"] },
      { name: "市场调研", tier: "core", aliases: ["市场调研", "市场分析", "竞品分析", "行业研究", "市场洞察"] },
      { name: "品牌推广", tier: "core", aliases: ["品牌推广", "品牌建设", "公关", "pr", "媒介", "广告投放", "整合营销"] },
      { name: "数字营销", tier: "core", aliases: ["数字营销", "seo", "sem", "信息流", "私域", "新媒体", "直播带货", "内容营销", "小红书", "抖音"] },
      { name: "回款管理", tier: "core", aliases: ["回款", "应收账款", "账期", "催收", "收款"] },
      { name: "客户关系维护", tier: "bonus", aliases: ["客户关系", "客情维护", "客户成功", "客户满意度", "续约", "复购"] },
      { name: "展会/活动", tier: "bonus", aliases: ["展会", "博览会", "路演", "沙龙", "活动策划", "发布会"] },
      { name: "销售团队管理", tier: "bonus", aliases: ["销售团队", "销售管理", "区域经理", "大区经理"] },
    ],
    lanes: [
      { id: "ka", label: "大客户销售", core: ["客户开发", "大客户销售", "商务谈判", "销售预测", "回款管理"] },
      { id: "channel", label: "渠道分销", core: ["渠道管理", "客户开发", "商务谈判", "销售预测"] },
      { id: "marketing", label: "市场品牌", core: ["市场调研", "品牌推广", "数字营销", "CRM"] },
    ],
  },
  {
    id: "finance-accounting",
    label: "财务与会计",
    keywords: ["财务", "会计", "税务", "审计", "出纳", "成本会计", "总账", "财务分析", "资金", "cfo", "财务经理", "财务总监"],
    majors: ["会计学", "财务管理", "审计学", "财政学", "金融学", "税务"],
    skills: [
      { name: "总账核算", tier: "core", aliases: ["总账", "账务处理", "记账", "凭证", "月结", "结账", "会计核算"] },
      { name: "成本核算", tier: "core", aliases: ["成本核算", "成本分析", "成本控制", "标准成本", "成本会计", "工时成本"] },
      { name: "税务申报", tier: "core", aliases: ["报税", "纳税申报", "税务筹划", "汇算清缴", "增值税", "出口退税", "税务"] },
      { name: "财务报表", tier: "core", aliases: ["财务报表", "合并报表", "三大表", "资产负债表", "利润表", "现金流量表", "ifrs", "准则"] },
      { name: "预算管理", tier: "core", aliases: ["预算管理", "全面预算", "预算编制", "rolling forecast", "经营预算", "预算控制", "年度预算"] },
      { name: "资金管理", tier: "core", aliases: ["资金管理", "现金流", "融资", "授信", "资金计划", "银承"] },
      { name: "审计", tier: "core", aliases: ["审计", "内审", "外审", "年审", "底稿", "事务所"] },
      { name: "财务分析", tier: "core", aliases: ["财务分析", "经营分析", "管理报表", "毛利分析", "差异分析", "财务bp", "三张表"] },
      { name: "内控合规", tier: "core", aliases: ["内控", "内部控制", "合规", "风控制度", "sox", "制度流程"] },
      { name: "财务系统", tier: "core", aliases: ["erp", "金蝶", "用友", "sap fi", "sap fico", "nc系统", "财务系统", "易飞"] },
      { name: "Excel建模", tier: "bonus", aliases: ["excel", "vba", "数据透视", "财务模型", "建模"] },
      { name: "职称/资格", tier: "bonus", aliases: ["cpa", "中级会计师", "注册会计师", "acca", "cma", "税务师", "初级会计"] },
      { name: "上市公司披露", tier: "bonus", aliases: ["信息披露", "年报", "ipo", "上市辅导", "券商"] },
      { name: "成本管控", tier: "bonus", aliases: ["降本", "成本优化", "费用管控", "成本降低"] },
    ],
    // 2026-12-14: 本赛道也有 14 个技能、0 个方向, 同样补齐。
    lanes: [
      { id: "gl", label: "总账与报表", core: ["总账核算", "财务报表", "财务系统"] },
      { id: "tax", label: "税务", core: ["税务申报", "财务报表", "内控合规"] },
      { id: "cost", label: "成本与管理会计", core: ["成本核算", "预算管理", "财务分析", "成本管控"] },
      { id: "treasury", label: "资金与审计", core: ["资金管理", "审计", "内控合规"] },
    ],
  },
  {
    id: "human-resources",
    label: "人力资源",
    keywords: ["人力资源", "人事", "hr", "hrbp", "招聘", "薪酬", "绩效", "组织发展", "培训", "员工关系", "猎头", "人才发展"],
    majors: ["人力资源管理", "心理学", "劳动与社会保障", "工商管理", "行政管理", "教育学"],
    skills: [
      { name: "招聘", tier: "core", aliases: ["招聘", "人才寻访", "猎头", "面试", "渠道招聘", "校园招聘", "校招", "社招", "简历筛选", "mapping"] },
      { name: "薪酬绩效", tier: "core", aliases: ["薪酬", "绩效考核", "绩效管理", "绩效体系", "okr", "kpi考核", "职级体系", "宽带薪酬", "调薪", "激励方案", "股权激励"] },
      { name: "员工关系", tier: "core", aliases: ["员工关系", "劳动关系", "入离职", "离职面谈", "员工沟通", "员工关怀"] },
      { name: "培训发展", tier: "core", aliases: ["培训", "人才发展", "学习发展", "l&d", "课程开发", "内训师", "培养体系"] },
      { name: "HRBP", tier: "core", aliases: ["hrbp", "业务伙伴", "hr partner", "人力bp"] },
      { name: "组织发展", tier: "core", aliases: ["组织发展", "od", "组织架构", "人才盘点", "继任者", "编制管理", "组织诊断"] },
      { name: "劳动法", tier: "core", aliases: ["劳动法", "劳动合同法", "劳动仲裁", "工伤", "竞业限制", "合规用工"] },
      { name: "社保公积金", tier: "core", aliases: ["社保", "公积金", "五险一金", "个税申报", "社保基数"] },
      { name: "HR系统", tier: "core", aliases: ["hris", "ehr", "人事系统", "workday", "北森", "金蝶s-hr", "hr系统", "考勤系统"] },
      { name: "雇主品牌", tier: "core", aliases: ["雇主品牌", "eap", "企业文化", "员工活动", "文化建设"] },
      { name: "人力规划", tier: "bonus", aliases: ["人力资源规划", "人力成本", "人效", "hc预算", "编制预算"] },
      { name: "人事事务", tier: "bonus", aliases: ["考勤", "档案管理", "人事档案", "劳动合同管理", "入职办理"] },
    ],
    lanes: [
      { id: "recruiting", label: "招聘方向", core: ["招聘", "雇主品牌", "HR系统", "薪酬绩效"] },
      { id: "hrbp", label: "HRBP/OD", core: ["HRBP", "组织发展", "员工关系", "培训发展", "薪酬绩效"] },
      { id: "cra", label: "薪酬福利", core: ["薪酬绩效", "社保公积金", "人力规划", "员工关系"] },
    ],
  },
  {
    id: "design-creative",
    label: "设计与创意",
    keywords: ["设计", "视觉", "ui", "ux", "平面", "美工", "美术", "交互", "品牌设计", "创意", "插画", "工业设计"],
    majors: ["视觉传达设计", "工业设计", "数字媒体艺术", "环境设计", "产品设计", "动画", "美术学", "艺术设计"],
    skills: [
      { name: "UI设计", tier: "core", aliases: ["ui", "界面设计", "视觉设计", "界面视觉", "app设计", "b端设计"] },
      { name: "交互设计", tier: "core", aliases: ["交互设计", "ux", "用户体验", "交互原型", "wireframe", "信息架构", "可用性"] },
      { name: "平面设计", tier: "core", aliases: ["平面设计", "海报设计", "画册设计", "宣传物料", "版面设计", "印刷工艺"] },
      { name: "品牌设计", tier: "core", aliases: ["品牌设计", "vi", "logo", "标志设计", "品牌视觉", "视觉规范"] },
      { name: "三维/渲染", tier: "core", aliases: ["3d", "建模", "c4d", "blender", "3dmax", "keyshot", "渲染", "效果图", "rhino"] },
      { name: "动效", tier: "core", aliases: ["动效", "动画", "motion", "ae", "after effects", "短视频剪辑", "pr剪辑"] },
      { name: "设计规范", tier: "core", aliases: ["设计规范", "组件库", "design system", "设计系统", "figma组件"] },
      { name: "用户研究", tier: "core", aliases: ["用户研究", "用户访谈", "竞品分析", "用户画像", "可用性测试"] },
      { name: "手绘插画", tier: "core", aliases: ["手绘", "插画", "原画", "绘画", "ip形象"] },
      { name: "设计工具", tier: "core", aliases: ["figma", "sketch", "photoshop", "illustrator", "ps", "ai软件", "axure", "xd", "coreldraw"] },
      { name: "摄影/视频", tier: "bonus", aliases: ["摄影", "拍摄", "修图", "视频制作", "分镜"] },
      { name: "电商视觉", tier: "bonus", aliases: ["电商设计", "详情页", "主图", "店铺装修", "天猫", "淘宝美工"] },
      { name: "空间/展陈", tier: "bonus", aliases: ["空间设计", "展厅", "展陈", "软装", "室内设计"] },
    ],
    lanes: [
      { id: "uiux", label: "UI/UX", core: ["UI设计", "交互设计", "设计规范", "用户研究", "设计工具"] },
      { id: "graphic", label: "平面/品牌", core: ["平面设计", "品牌设计", "手绘插画", "设计工具"] },
    ],
  },
  {
    id: "supply-chain",
    label: "供应链与采购",
    // 2026-12-14: 去掉裸「计划」——「经营计划」「培训计划」「工作计划」全都会命中它,
    // 实测「总裁办主任」就是被这个词拉进供应链赛道的。换成有行业含义的组合词。
    keywords: ["采购", "供应链", "物流", "仓储", "生产计划", "物料计划", "pmc", "关务", "sqe", "供应商", "仓管", "外贸跟单"],
    majors: ["物流管理", "供应链管理", "采购管理", "国际经济与贸易", "工业工程", "交通运输"],
    skills: [
      { name: "供应商管理", tier: "core", aliases: ["供应商管理", "供应商开发", "供应商评估", "sqe", "合格供应商", "供应商审核"] },
      { name: "采购执行", tier: "core", aliases: ["采购", "询价", "比价", "议价", "下单", "采购订单", "po"] },
      { name: "库存管理", tier: "core", aliases: ["库存管理", "安全库存", "库存周转", "库存周转率", "呆滞料", "仓库盘点"] },
      { name: "仓储物流", tier: "core", aliases: ["仓储", "仓库", "wms", "物流", "运输", "配送", "发货", "第三方物流"] },
      { name: "生产计划", tier: "core", aliases: ["生产计划", "排产", "mrp", "pmc", "物料计划", "交期", "主计划"] },
      { name: "成本优化", tier: "core", aliases: ["降本", "成本优化", "年降", "cost down", "价格谈判"] },
      { name: "关务", tier: "core", aliases: ["报关", "关务", "进出口", "信用证", "清关", "商检"] },
      { name: "合同与订单", tier: "core", aliases: ["合同管理", "订单管理", "交期跟踪", "外贸跟单", "订单交付"] },
      { name: "质量体系", tier: "core", aliases: ["iso9001", "iatf16949", "体系审核", "品质管理", "iqc", "抽检"] },
      { name: "ERP供应链", tier: "core", aliases: ["sap mm", "erp", "金蝶k3", "用友u8", "mrp系统", "供应链系统"] },
      { name: "招标采购", tier: "bonus", aliases: ["招标", "集中采购", "战略采购", "框架协议"] },
      { name: "跨境物流", tier: "bonus", aliases: ["跨境", "海运", "空运", "货代", "集拼", "保税"] },
      { name: "精益改善", tier: "bonus", aliases: ["精益", "6s", "持续改善", "lean"] },
    ],
    // 2026-12-14: 本赛道原有 13 个技能却**一个方向都没有** ⇒ 覆盖率按整条赛道算,
    // 一个纯采购的人相对「采购+仓储+关务」全清单永远不达标。按真实分工拆四个方向。
    lanes: [
      { id: "sourcing", label: "采购与寻源", core: ["供应商管理", "采购执行", "成本优化", "招标采购"] },
      { id: "warehouse", label: "仓储物流", core: ["仓储物流", "库存管理", "跨境物流"] },
      { id: "planning", label: "计划与交付", core: ["生产计划", "合同与订单", "库存管理", "ERP供应链"] },
      { id: "trade", label: "关务与质量", core: ["关务", "质量体系", "合同与订单"] },
    ],
  },
  {
    /**
     * 行政与综合管理 (2026-12-14 新增)
     *
     * 为什么必须有: 生产上唯一的项目就是「总裁办主任」。这个岗位此前唯一能命中的是
     * 「供应链与采购」—— 而且只是 JD 里「经营计划」的「计划」二字撞上了供应链关键词,
     * 一个技能都没命中 (affinity 0.13)。于是必备项被派生成「供应商管理/采购执行/库存管理…」,
     * 13 位候选人全部判「不匹配」(实测 0–55 分)。
     *
     * 这条赛道不是凭空写的技能表, 关键词与技能都取自这个项目 JD 的实际措辞:
     *   年度战略目标与经营计划、制度流程体系、重要会议组织、项目申报、政府协会对接接待、
     *   文件合同档案归档、组织协调与文字组织能力。
     */
    id: "general-management",
    label: "行政与综合管理",
    keywords: [
      "行政", "总裁办", "总经办", "总经理办公室", "董事长办公室", "董秘", "综合管理",
      "总经理助理", "总裁助理", "办公室主任", "综合办公室", "督办", "会务",
      "项目申报", "政府事务", "外联", "接待",
    ],
    majors: ["行政管理", "公共事业管理", "工商管理", "秘书学", "汉语言文学", "公共管理"],
    skills: [
      { name: "经营计划", tier: "core", aliases: ["经营计划", "年度经营计划", "战略目标", "目标分解", "经营分析", "年度规划", "经营目标"] },
      { name: "制度建设", tier: "core", aliases: ["制度建设", "制度体系", "规章", "流程体系", "流程搭建", "流程优化", "管理规范", "制度修订", "流程修订", "制度编写"] },
      { name: "会议管理", tier: "core", aliases: ["会议管理", "会议组织", "会议纪要", "重要会议", "例会", "经营管理会", "会议筹备", "会务筹备", "会议安排"] },
      { name: "公文写作", tier: "core", aliases: ["公文", "公文写作", "汇报材料", "材料撰写", "文字组织", "工作总结", "讲话稿", "红头文件", "公文流转", "公文处理", "文件起草", "公文起草"] },
      { name: "督办落实", tier: "core", aliases: ["督办", "事项跟踪", "重点事项", "跟进落实", "闭环管理", "执行力跟踪", "交办", "事项催办", "跟踪落实"] },
      { name: "政府事务", tier: "core", aliases: ["政府事务", "政府对接", "协会", "外联", "政企", "公共关系", "政府关系", "行业协会"] },
      { name: "项目申报", tier: "core", aliases: ["项目申报", "政府补贴", "资质申报", "高新申报", "专项资金", "知识产权申报", "科技项目"] },
      { name: "档案证照", tier: "core", aliases: ["档案管理", "证照", "印章", "商标", "资质管理", "合同归档", "文件归档", "档案归集", "档案", "归档"] },
      { name: "行政后勤", tier: "core", aliases: ["行政事务", "后勤", "办公用品", "车辆管理", "食堂", "安保", "行政采购", "固定资产", "物资采购", "考勤管理", "资产管理"] },
      { name: "接待会务", tier: "core", aliases: ["接待", "商务接待", "外事接待", "会务", "大型活动", "来访"] },
      { name: "跨部门统筹", tier: "core", aliases: ["跨部门", "统筹协调", "组织协调", "综合协调", "协调推进"] },
      { name: "办公信息化", tier: "bonus", aliases: ["oa", "办公自动化", "协同办公", "流程信息化", "钉钉", "企业微信"] },
      { name: "三会事务", tier: "bonus", aliases: ["三会", "股东会", "董事会", "信息披露", "投资者关系"] },
      { name: "企业文化", tier: "bonus", aliases: ["企业文化", "员工活动", "团建", "文化落地"] },
    ],
    lanes: [
      { id: "gm-office", label: "总经办/综合管理", core: ["经营计划", "制度建设", "督办落实", "跨部门统筹", "公文写作"] },
      { id: "admin", label: "行政后勤", core: ["行政后勤", "档案证照", "会议管理", "接待会务"] },
      { id: "gov", label: "政府事务与申报", core: ["政府事务", "项目申报", "公文写作", "接待会务"] },
    ],
  },
  {
    /**
     * 电商与新媒体运营 (2026-12-14 新增)
     *
     * 依据: 库里实际存在「直播运营」「本地生活主播」「电商客服（暑假兼职）」这类候选人,
     * 在此之前分别被误判成「供应链与采购」「人力资源」「设计与创意」。
     * 客户侧 (皇派门窗) 是要做门店/招商/渠道的消费品制造企业, 这类岗位会持续出现。
     */
    id: "ecommerce-ops",
    label: "电商与新媒体运营",
    keywords: [
      "电商", "直播", "主播", "短视频", "新媒体", "内容运营", "社群", "私域", "用户运营",
      "店铺运营", "带货", "抖音", "小红书", "天猫", "淘宝", "京东", "拼多多",
    ],
    majors: ["电子商务", "市场营销", "新闻传播学", "网络与新媒体", "广告学", "数字媒体"],
    skills: [
      { name: "直播运营", tier: "core", aliases: ["直播运营", "直播间", "场控", "中控", "直播策划", "直播复盘", "直播排期"] },
      { name: "主播出镜", tier: "core", aliases: ["主播", "出镜", "口播", "达人", "带货主播"] },
      { name: "短视频内容", tier: "core", aliases: ["短视频", "脚本", "选题", "内容策划", "拍摄剪辑", "视频号", "爆款"] },
      { name: "店铺运营", tier: "core", aliases: ["店铺运营", "天猫", "淘宝", "京东", "拼多多", "店铺装修", "上新", "详情页优化"] },
      { name: "投流推广", tier: "core", aliases: ["投流", "千川", "直通车", "信息流", "投放", "roi", "付费推广", "巨量"] },
      { name: "用户增长", tier: "core", aliases: ["用户增长", "拉新", "留存", "私域", "社群运营", "会员运营", "复购"] },
      { name: "数据复盘", tier: "core", aliases: ["转化率", "gmv", "复盘", "数据看板", "uv价值", "客单价"] },
      { name: "商品管理", tier: "core", aliases: ["选品", "商品管理", "库存周转", "sku管理", "价格体系"] },
      { name: "客服售后", tier: "core", aliases: ["客服", "售后", "dsr", "评价管理", "退款", "工单"] },
      { name: "达人商务", tier: "bonus", aliases: ["达人对接", "商务对接", "招商", "团长", "mcn"] },
      { name: "跨境平台", tier: "bonus", aliases: ["亚马逊", "tiktok", "独立站", "shopee", "速卖通"] },
      { name: "内容合规", tier: "bonus", aliases: ["广告法", "违禁词", "内容审核", "合规发布"] },
    ],
    lanes: [
      { id: "live", label: "直播电商", core: ["直播运营", "主播出镜", "投流推广", "商品管理"] },
      { id: "content", label: "内容与新媒体", core: ["短视频内容", "用户增长", "数据复盘"] },
      { id: "store", label: "平台店铺", core: ["店铺运营", "投流推广", "客服售后", "数据复盘"] },
    ],
  },
];

/** 赛道索引 */
const TRACK_BY_ID = new Map<TrackId, Track>(TRACKS.map((t) => [t.id, t]));

export function getTrack(id: TrackId): Track {
  const t = TRACK_BY_ID.get(id);
  if (!t) throw new Error(`未知赛道: ${id}`);
  return t;
}

// ============== 归一化与匹配 ==============

/** 文本归一: 小写 / 分隔符转空格 / 空白折叠为单空格
 *
 *  注意: **不能把空格删掉** — 删了会让词边界失效 ("pytorch torch" 变成
 *  "pytorchtorch", 边界正则匹配不上)。2026-11-27 修。 */
export function normalize(input: string): string {
  return String(input || "")
    .toLowerCase()
    .replace(/[，,、/|;；·]+/g, " ")
    .replace(/[\s\u3000]+/g, " ")
    .trim();
}

/**
 * 把技能词展开成「规范名 + 全部别名」。
 *
 * 为什么需要: 岗位适配自动从 JD 派生必备项时, 拿到的是**规范名**(如「Agent 编排」),
 * 而候选人的技能栏里写的是 LangChain / Dify / 智能体开发 —— 直接拿规范名去匹配永远不命中。
 * 展开后再逐个匹配, 才等价于"这个人会不会这件事"。
 *
 * 若传入的词不在词表里(自定义技能), 原样返回, 仍然可以字面匹配。
 */
export function expandSkillTerm(term: string): string[] {
  const key = String(term || "").trim();
  if (!key) return [];
  const lower = key.toLowerCase();
  for (const track of TRACKS) {
    for (const sk of track.skills) {
      if (sk.name.toLowerCase() === lower || sk.aliases.some((a) => a.toLowerCase() === lower)) {
        return [sk.name, ...sk.aliases];
      }
    }
  }
  return [key];
}

/** 供外部复用的词命中判断 (与赛道判定同一套边界规则, 避免两处口径分叉) */
export function matchToken(haystackInput: string, needle: string): boolean {
  return hasToken(normalize(haystackInput), needle);
}

/**
 * 从一段自由文本里认出**词表内的技能**, 返回规范名集合。
 *
 * 2026-11-29 新增。用途: 「技能增长」子指标需要比较"早期项目用过什么技术"和
 * "最近项目用过什么技术", 差集就是这个人近年新学的东西。
 *
 * 为什么不直接用 project.techStack 字段: 生产解析链路 (api/resume/parse) 根本不产
 * techStack —— 全仓库对这个字段零引用, 落库率约 9%。而项目描述是必填的,
 * 拿描述去反查词表比等一个永远为空的字段靠谱。
 *
 * @param text 项目描述 / 技术栈 / 简历片段, 任意自由文本
 * @param limit 最多返回多少个词元 (防止极端长文本拖慢)
 */
export function detectSkillTokens(text: string, limit = 40): string[] {
  const hay = normalize(text);
  if (!hay) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const track of TRACKS) {
    for (const sk of track.skills) {
      if (seen.has(sk.name)) continue;
      // 规范名命中, 或任一别名命中即算
      if (hasToken(hay, sk.name) || sk.aliases.some((a) => hasToken(hay, a))) {
        seen.add(sk.name);
        out.push(sk.name);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

/** 单词是否在文本中出现
 *
 *  2026-11-27 修: 纯 ASCII 别名一律走词边界匹配。
 *  原先只对 1-2 字符别名做边界, 导致 "ems" 命中 "systems"、"pcs" 命中 "topics",
 *  实测把「前端架构师」误判成新能源赛道。中文别名仍用 includes (中文无词边界)。 */
function hasToken(haystack: string, needle: string): boolean {
  const n = needle.toLowerCase().replace(/[\s\u3000]+/g, " ").trim();
  if (!n) return false;
  const isAscii = /^[a-z0-9+#./_ -]+$/.test(n);
  if (isAscii) {
    // 多词别名允许中间任意空白: "spring boot" -> "spring\s*boot"
    const esc = n
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/ +/g, "\\s*");
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, "i").test(haystack);
  }
  return haystack.includes(n.replace(/ /g, ""));
}

/** 从一堆自由文本里判定赛道倾向 + 技能命中
 *
 *  @param texts        全部判定文本 (岗位/公司/简历原文/经历/项目)
 *  @param declaredText 候选人**自述**的技能与技术栈, 用于区分"提过"与"会"
 */
export function detectTracks(texts: string[], declaredText = ""): TrackHit[] {
  const raw = texts.filter(Boolean).join(" \n ");
  const hay = normalize(raw);
  const declaredHay = declaredText ? normalize(declaredText) : "";

  const hits: TrackHit[] = [];
  for (const track of TRACKS) {
    const coreHits: string[] = [];
    const bonusHits: string[] = [];
    const declaredHits: string[] = [];
    for (const skill of track.skills) {
      const inText = skill.aliases.some((a) => hasToken(hay, a)) || hasToken(hay, skill.name);
      // 自述技能本身也是证据: 候选人写了"会 LangGraph", 不必要求别处再提一次
      const inDeclared =
        declaredHay.length > 0 &&
        (skill.aliases.some((a) => hasToken(declaredHay, a)) || hasToken(declaredHay, skill.name));
      if (!inText && !inDeclared) continue;
      if (skill.tier === "core") coreHits.push(skill.name);
      else bonusHits.push(skill.name);
      if (inDeclared) declaredHits.push(skill.name);
    }
    // 未提供自述技能时退化为全文本命中 (保持旧行为, 便于单独测 detectTracks)
    const effectiveDeclared = declaredHay ? declaredHits : coreHits;
    const kwHit = track.keywords.filter((k) => hasToken(hay, k)).length;

    const coreTotal = track.skills.filter((s) => s.tier === "core").length || 1;
    const rawCoreRate = coreHits.length / coreTotal;

    // 有 lanes 时: 覆盖率取**最佳技能方向**, 并对"覆盖多个方向"给一点加分
    // (2026-11-27: 纯前端候选人全赛道命中率只有 10%, 但前端方向能到 80%+)
    let lane: TrackHit["lane"];
    let coreRate = rawCoreRate;
    if (track.lanes && track.lanes.length > 0) {
      let best: NonNullable<TrackHit["lane"]> | null = null;
      for (const l of track.lanes) {
        const hits = coreHits.filter((n) => l.core.includes(n));
        const rate = hits.length / (l.core.length || 1);
        if (!best || rate > best.rate) {
          best = { id: l.id, label: l.label, rate: Number(rate.toFixed(3)), hits, total: l.core.length };
        }
      }
      if (best) {
        lane = best;
        // 多方向覆盖的复合型人才略加分 (上限 +5%)
        const coveredLanes = track.lanes.filter((l) => {
          const n = coreHits.filter((x) => l.core.includes(x)).length;
          return n / (l.core.length || 1) >= 0.5;
        }).length;
        const bonus = coveredLanes >= 2 ? Math.min(0.05, (coveredLanes - 1) * 0.03) : 0;
        coreRate = Math.min(1, best.rate + bonus);
      }
    }

    // 倾向强度: 关键词命中(最多 5 个封顶) 占 40% + 核心技能命中率 占 60%
    const kwScore = Math.min(1, kwHit / 3);
    const affinity = Number((kwScore * 0.4 + Math.min(1, coreRate / 0.5) * 0.6).toFixed(3));

    if (coreHits.length > 0 || kwHit > 0) {
      hits.push({
        trackId: track.id,
        label: track.label,
        coreHits,
        declaredHits: effectiveDeclared,
        bonusHits,
        coreRate: Number(coreRate.toFixed(3)),
        rawCoreRate: Number(rawCoreRate.toFixed(3)),
        lane,
        affinity,
      });
    }
  }

  // 排序 (2026-12-14 改):
  //   原来只按 affinity 排, 而 affinity 有封顶 1.00 ⇒ 一旦两条赛道都封顶就退化成
  //   「谁核心技能多谁第一」。实测「直播运营」因此被判成供应链 (仓储物流/生产计划/ERP 3 项)
  //   压过他真正的主业电商 (直播运营/主播出镜/数据复盘 3 项)。
  //
  //   现在的优先级:
  //   1) 自述技能命中数 —— 候选人自己写在技能栏里的, 最能代表"我干这个";
  //   2) affinity;
  //   3) 核心命中数。
  //   实测: 直播运营 电商 declared=1 > 供应链 declared=3? 否 —— 见下一条注释。
  //
  //   ⚠️ 但单纯按 declared 排会把「资深开发工程师」(软件 declared=5) 之外的人排乱,
  //   所以只在**同 affinity 档位内**用 declared 破平: 先比 affinity, 再比 declared。
  return hits.sort(
    (a, b) =>
      b.affinity - a.affinity ||
      b.declaredHits.length - a.declaredHits.length ||
      b.coreHits.length - a.coreHits.length
  );
}

/** 取主导赛道 (倾向最强的那个), 无明显倾向返回 null */
export function primaryTrack(hits: TrackHit[]): TrackHit | null {
  if (!hits.length) return null;
  const top = hits[0];
  // 2026-11-27 修: **至少 2 项核心技能命中**才算判定成功 (原先是 0 项或倾向够高即可)。
  //
  // 实测踩坑 (46 份真实简历):
  //   - 「海外销售总监」在一家叫「同德新材料科技」的公司工作 → 纯靠公司名关键词
  //     凑出 affinity 0.267 被判成新材料赛道, 核心技能命中 0 项
  //   - 「HRBP」简历里写了"按教程复现微调、API调用" → 命中 1 项核心技能「大模型微调」,
  //     加上大模型/训练/多模态 3 个关键词 → affinity 0.571, 被判成人工智能赛道
  //   - 「财务及经营分析总监」主导过 ERP 系统搭建 → 命中「MES/数字化」, 被判成智能制造
  //
  // 共同点: 单点证据 + 关键词堆叠就能定赛道。关键词只能说明"接触过这个领域",
  // 定赛道至少要 2 项核心技能**出现在本人自述的技能/技术栈里**, 才算"确实干这一行"。
  // 门槛: 自述技能 ≥1 项 + 结构化文本共 ≥2 项。
  //
  // 为什么要"自述 ≥1": 只要求文本命中 2 项时, HRBP 简历里"使用国内外AI语言模型工具"
  // 加上经历里的"复现微调、多模态"就凑够 2 项, 仍会被判成人工智能赛道。
  // 自述技能栏是本人主动声明"我会什么", 门槛放在这里最接近真实含义。
  // 宁可不判(未判定只丢技能覆盖分, 不扣分), 也不要判错(判错会按错误赛道打分)。
  if (top.declaredHits.length < 1 || top.coreHits.length < 2) return null;
  // 倾向过低时进一步提高门槛
  if (top.affinity < 0.25) return null;
  return top;
}

/** 专业对口度: 返回 0-1 (专业关键词命中目标赛道对口专业) */
export function majorAffinity(major: string | null | undefined, trackId: TrackId | null): number | null {
  const m = normalize(major || "");
  if (!m) return null;
  if (!trackId) return null;
  const track = getTrack(trackId);
  const hit = track.majors.some((k) => hasToken(m, k));
  return hit ? 1 : 0;
}

/** 从专业名推断最可能赛道 (无简历技能数据时的降级路径) */
export function trackFromMajor(major: string | null | undefined): TrackId | null {
  const m = normalize(major || "");
  if (!m) return null;
  let best: { id: TrackId; n: number } | null = null;
  for (const t of TRACKS) {
    const n = t.majors.filter((k) => hasToken(m, k)).length;
    if (n > 0 && (!best || n > best.n)) best = { id: t.id, n };
  }
  return best ? best.id : null;
}

/**
 * 扁平技能标签 (去重 + 保留层级), 用于画像标签展示
 *
 * 2026-12-14 改 (维护者: 「细分赛道不完善」的现网截图):
 *   原来把**所有命中赛道**的技能平铺成一个列表。实测「武威项目副总兼集团商务经理」一个人
 *   就凑出 招聘/组织发展(人力) + 采购执行(供应链) + 内控合规(财务) + 法规注册(生物医药)
 *   + 跨境物流(供应链) 六个标签, 横跨四条赛道 —— 看着像随机抓词, 根本读不出这个人干什么的。
 *
 * 根因: detectTracks 只要**一个**弱同义词命中就让整条赛道成立 (如「注册」命中「法规注册」),
 *   而这里又把所有赛道无条件摊平。
 *
 * 现在只保留**可信赛道**的标签:
 *   1. 主赛道 (亲和度最高那条) 必留 —— 那是这个人的主业;
 *   2. 其他赛道要留下, 必须核心命中 ≥2 项 (单点命中视为偶然撞词);
 *   3. 且亲和度不低于主赛道的 60% (差太远说明只是擦边)。
 * 宁可少显示几个标签, 也不要让人看不出主线。
 */
export function flattenSkillTags(hits: TrackHit[], limit = 12): { name: string; tier: SkillTier; track: string }[] {
  if (!hits.length) return [];
  const topAffinity = hits[0].affinity || 0;
  const credible = hits.filter((h, i) => {
    if (i === 0) return true; // 主赛道
    if (h.coreHits.length < 2) return false; // 单点命中不算
    return h.affinity >= topAffinity * 0.6;
  });

  const seen = new Set<string>();
  const out: { name: string; tier: SkillTier; track: string }[] = [];
  // 先核心后加分, 保证核心标签优先露出
  for (const tier of ["core", "bonus"] as SkillTier[]) {
    for (const h of credible) {
      const names = tier === "core" ? h.coreHits : h.bonusHits;
      for (const n of names) {
        if (seen.has(n)) continue;
        seen.add(n);
        out.push({ name: n, tier, track: h.label });
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}
