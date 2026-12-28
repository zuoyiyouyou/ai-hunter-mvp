/**
 * 简历解析的输入/输出预算与文本清洗。
 *
 * 单独放一个无依赖模块的原因: 这里的每个常量与函数都对应一次真实事故,
 * 值得被单测钉住; 而 resume-parser.ts 会拖进 prisma / llm 依赖, 单测环境跑不起来。
 *
 * 事故 1 (输出预算, 2026-11-28):
 *   MiniMax-M3 是推理模型, 会先把输出 token 花在 <think> 上。原来固定 max_tokens=6000,
 *   一份 7244 字的架构师简历 reasoning_tokens 就近 4000、finish_reason=length,
 *   正文 JSON 一个字符都没产出。think 被 llm.ts 剥掉后返回空串, 上游当"解析失败"
 *   → 空 schema 入库, **全程不报错**。6000 与 4000 同样失败, 16000 稳定成功。
 *   注意: max_tokens 是生成上限, 不按上限计费, 调大不增加成本。
 *
 * 事故 2 (输入截断, 2026-11-28 同日发现):
 *   原模板 `resumeText.slice(0, 4000)` 只保留开头 4000 字, 注释还写着
 *   "超长简历只看前 4000 字已能覆盖核心信息" —— 这个假设是错的。
 *   中文简历常把教育/证书/早期经历放在最后: 实测王卓那份 7244 字简历,
 *   西京学院在第 6843 字, 于是 education 整段丢失, 基础维度三项(学位/院校/专业)
 *   全部算不出来, 整个基础维度被 50% 守卫打成 null, 综合分直接少一个 0.2 权重维度。
 *
 * 最终策略 (2026-11-28):
 *   光调大 output 预算治不了根 —— 推理长度随内容波动, 16000 仍会截断 (见事故 3)。
 *   所以抽取改成两段式:
 *     快模式 = 关掉推理 (thinking: disabled) + 8000 预算, 实测 5-15s 出完整 JSON;
 *     深思兜底 = 开启推理 + 24000 预算, 只在快模式拿不到合法 JSON 时用。
 *   抽取是机械任务, 不需要思考; 思考反而会吃掉本该留给 JSON 的预算。
 *
 * 事故 4 (切模型后失效, 2026-12-08):
 *   上面「快模式 = 关掉推理」的前提在切到 **M3.1-Flash** 后**不成立了**:
 *     - M3.1-Flash **不接受** thinking.type="disabled"
 *       (实测 HTTP 400: "requires adaptive thinking; thinking.type=disabled is not allowed")
 *     - llm.ts 的 THINKING_DISABLED_UNSUPPORTED 白名单因此**不下发** thinking 字段,
 *       但模型**仍然走 adaptive thinking** (实测 reasoning_tokens ≈ 250-350)
 *   ⇒ 快模式实际是「关不掉推理的深思模式」, 8000 预算被推理 + 完整 JSON 一起吃掉:
 *     实测 completion=8000 (打满), finish_reason=**length** ⇒ **JSON 被截断 → 解析失败**
 *     实测同一个 prompt 给 16000 预算 ⇒ completion=8970, finish_reason=**stop** ⇒ 成功
 *   ⇒ 快模式预算从 8000 提到 **16000**, 让完整 JSON 装得下。
 *     (max_tokens 是生成上限, 不按上限计费, 调大不增加成本)
 *
 * 事故 5 (超时窗口, 2026-12-08):
 *   M3.1-Flash 实测生成速率 = **91~125 tok/s**
 *   ⇒ 输出 8000 token 需 64~88s, 输出 9000 token 需 72~99s
 *   而原来的 perCallTimeout = 60s **比最短耗时还短** ⇒ 每次必然超时
 *   ⇒ 生产实测: 每次解析恰好 240.010s = 4 × 60.005s, 结果全是 null,
 *     且 LLMUsage 里 tok=9377 说明 LLM 其实已成功, 只是被 60s 窗口砍掉 (白烧 token)
 *   ⇒ perCallTimeout 提到 180s (见 resume-parser.ts)
 */
/**
 * 快模式输出预算。
 *
 * 2026-12-08: 8000 → 16000。
 *   原因: M3.1-Flash 关不掉推理 (见文件头"事故 4"), 8000 会被推理 + JSON 吃满并截断
 *   (实测 finish_reason=length); 16000 时 finish_reason=stop, JSON 完整。
 *   16000 也能覆盖深思模式的极端情况 (实测 completion=8970)。
 */
export const RESUME_PARSE_MAX_TOKENS = 16000;

/**
 * 深思模式输出预算 (推理开启时)。
 *
 * 事故 3 (2026-11-28): 把预算提到 16000 仍然不够。实测 9261 字的简历 reasoning 吃掉
 * 绝大部分预算, 正文 JSON 只吐出 788 字符就被截断(finish_reason=length), 整份解析失败;
 * 而 11687 字的另一份反而成功 —— 推理长度随简历内容波动, 不能靠"够长就行"赌。
 * 24000 是实测 API 接受的上限值, 作为深思兜底。
 */
export const RESUME_PARSE_THINK_MAX_TOKENS = 24000;

/** 送进模型的简历文本上限 (字符)。超过则保头 + 保尾, 见 clipResumeText */
export const RESUME_INPUT_MAX_CHARS = 12000;

/** 截断时开头保留的比例, 其余给结尾 (教育/证书/联系方式常在尾部) */
export const RESUME_HEAD_RATIO = 0.7;

/** 全空返回(推理吃满预算)的失败原因标记, 便于在日志/统计里与"模型答非所问"区分 */
export const REASONING_EXHAUSTED_REASON = "empty_completion_reasoning_exhausted";

/**
 * 判断模型返回是否是"空正文"。
 *
 * 只有 think 没有正文时, llm.ts 会把 think 剥掉, 交给调用方的就是一个纯空串。
 * 这种情况下重试更高温度没用, 需要的是更大的输出预算, 所以要能单独识别。
 */
export function isReasoningExhausted(raw: string | null | undefined): boolean {
  return !raw || raw.trim().length === 0;
}

/** 疑似 PDF 水印/编码残留: 一长串不含空白的字母数字符号 */
const NOISE_LINE_RE = /^[A-Za-z0-9+/=~_\-.]{40,}$/;

/**
 * 去掉简历文本里的噪声: PDF 水印串 + 连续重复行。
 *
 * 为什么值得做: 实测某份简历尾部是几十行重复的 `86c164cfa7e0ac5f...~~`,
 * 这是 PDF 水印被当成文字抽出来了。它既浪费上下文预算, 也会把模型注意力引到垃圾上。
 * 连续重复行(分页水印、页眉页脚)折叠掉。
 */
export function stripResumeNoise(text: string): string {
  if (!text) return "";
  const out: string[] = [];
  let prev: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && NOISE_LINE_RE.test(line)) continue; // 水印/编码残留
    if (line && line === prev) continue; // 连续重复行
    out.push(raw);
    if (line) prev = line;
  }
  return out.join("\n");
}

/**
 * 把简历文本裁到模型输入预算内: 保头 + 保尾, 中间用省略标记代替。
 *
 * 为什么不只留开头: 见文件头"事故 2"。教育经历/证书/职称在中文简历里经常排在最后,
 * 只留开头等于系统性丢失学历信息 —— 而学历是基础维度里证据最硬的一项。
 */
export function clipResumeText(text: string, limit: number = RESUME_INPUT_MAX_CHARS): string {
  const clean = stripResumeNoise(text || "");
  if (clean.length <= limit) return clean;
  const headLen = Math.floor(limit * RESUME_HEAD_RATIO);
  const tailLen = limit - headLen;
  const omitted = clean.length - limit;
  return (
    clean.slice(0, headLen) +
    `\n\n...(中间省略 ${omitted} 字, 已保留简历开头与结尾)...\n\n` +
    clean.slice(clean.length - tailLen)
  );
}
