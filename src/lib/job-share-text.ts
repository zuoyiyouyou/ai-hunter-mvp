// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12)
// src/lib/job-share-text.ts
//
// 共享文本脱敏/提取工具 (供多个 API 路由 + 海报生成复用)
// 跟 src/app/api/jobs/[token]/route.ts 里的实现保持一致
//
// v0.7.5.4+: 加 llmMaskJd (LLM 二次脱敏 + 规则兜底)

// ============== 提取 ==============

/**
 * 提取 JD 第一行作为 title
 * 优先级: "岗位: xxx" > "职位: xxx" > "【岗位职责】" > 第一行非空文本
 * 支持中英文冒号 (ASCII : 和中文 :)
 */
export function extractTitle(jd: string): string {
  if (!jd) return "招聘职位";
  const colon = "[:\uFF1A]"; // 兼容 ASCII : 和中文 :
  const m1 = jd.match(new RegExp(`岗位${colon}\\s*(.+?)(?:\\n|$)`));
  if (m1) return m1[1].trim().slice(0, 60);
  const m2 = jd.match(new RegExp(`职位${colon}\\s*(.+?)(?:\\n|$)`));
  if (m2) return m2[1].trim().slice(0, 60);
  const m3 = jd.match(/【(.+?)】/);
  if (m3) return m3[1].trim().slice(0, 60);
  const firstLine = jd.split("\n").map((l) => l.trim()).find((l) => l);
  return (firstLine || "招聘职位").slice(0, 60);
}

/**
 * 提取薪酬
 * 例: "薪酬: 35-50K" → "35-50K"
 *     "薪资: 30-50K · 14薪" → "30-50K · 14薪"
 */
export function extractSalary(jd: string): string {
  if (!jd) return "面议";
  const m1 = jd.match(/薪[资酬][::]?\s*([^\n]+)/);
  if (m1) {
    const s = m1[1].trim();
    if (/\d+\s*[-~到至]?\s*\d*\s*[Kk万]/.test(s)) return s.slice(0, 60);
    if (/面议/.test(s)) return "面议";
  }
  const m2 = jd.match(/\d+\s*[-~到至]\s*\d+\s*[Kk万]/);
  if (m2) return m2[0];
  const m3 = jd.match(/\d+\s*[Kk万]/);
  if (m3) return m3[0];
  return "面议";
}

// ============== 地址脱敏 ==============

const CHINA_CITIES = [
  "北京", "上海", "广州", "深圳", "杭州", "成都", "武汉", "南京", "苏州",
  "重庆", "天津", "西安", "青岛", "长沙", "郑州", "东莞", "宁波", "佛山",
  "合肥", "厦门", "福州", "济南", "无锡", "沈阳", "大连", "昆明", "珠海",
  "中山", "惠州", "常州", "嘉兴", "泉州", "绍兴", "南通", "温州", "徐州",
  "盐城", "扬州", "镇江", "台州", "泰州", "金华",
];

/**
 * 地址脱敏: 保留 "城市+区/县",具体路/街/号/大厦 替换为 "(大致位置)"
 *
 * 例: "上海徐汇区漕河泾开发区" → "上海徐汇区（大致位置）"
 *     "北京市朝阳区建国路 88 号 SOHO 现代城 A 座 18 楼" → "北京朝阳区（大致位置）"
 *
 * 策略: 扫描法 — 找 "城市 + 任意 0-40 字符 + 区/县",保留到 区/县,之后替换。
 * 排除 "市区" 误匹配 (即 区 前面是 市)。
 */
export function maskAddress(jd: string): string {
  if (!jd) return jd;
  let result = jd;

  for (const city of CHINA_CITIES) {
    let pos = 0;
    while (true) {
      const idx = result.indexOf(city, pos);
      if (idx === -1) break;

      const start = idx + city.length;
      let cutAt = -1;

      // 在 city 之后最多 40 字符内找 第一个 "区" 或 "县"
      for (let i = 0; i < 40; i++) {
        const ch = result[start + i];
        if (!ch || ch === "\n") break;
        if (ch === "区" || ch === "县") {
          // 排除 "市区" 这种 — 区前面是市
          const prev = result[start + i - 1] || "";
          if (ch === "区" && prev === "市") continue;
          cutAt = start + i;
          break;
        }
      }

      if (cutAt === -1) {
        pos = start;
        continue;
      }

      // 替换: 保留 city + 城市内 + 区/县, 区/县之后到行末 → "（大致位置）"
      const before = result.slice(0, idx);
      const cityPart = result.slice(idx, cutAt + 1); // 含区/县
      const afterFull = result.slice(cutAt + 1);
      const newlineIdx = afterFull.indexOf("\n");
      const afterRest = newlineIdx === -1 ? "" : afterFull.slice(newlineIdx);

      result = before + cityPart + "（大致位置）" + afterRest;
      pos = before.length + cityPart.length + "（大致位置）".length;
    }
  }
  return result;
}

// ============== 联系方式正则兜底脱敏 ==============

/**
 * 规则脱敏: 用正则扫 JD 文本里的联系方式痕迹 (微信/手机/邮箱/链接/HR 名)
 * 这是 llmMaskJd 的**前置步骤** — 永远会跑,不依赖 LLM
 */
export function maskContactRule(jd: string): string {
  if (!jd) return jd;
  let r = jd;

  // 1. 微信号: wechat / wx / 微信 / weixin + 分隔符(冒号或空格)+ 4-30 位账号
  //    支持 "微信: wechat: hr_xxx" (二次冒号) + "微信 hr_xxx" (空格) 两种格式
  //    用 (?:[:：\s]+) 让冒号/空格都算分隔符,内部 (?<![a-z]) 避免把 "wechat" 当账号
  r = r.replace(
    /(wechat|wx|微信|weixin)(?:[:：\s]+(?:wechat|wx|微信|weixin))*(?:[:：\s]+)([A-Za-z0-9_-]{4,30})/gi,
    (m, kw, _acct) => kw + " [已脱敏]"
  );
  //    兼容: 关键字 + 直接接账号(无分隔)  ← 不太可能出现,作为兜底
  r = r.replace(
    /(?<![A-Za-z0-9_-])(wechat|wx|微信|weixin)([:：\s]+)([A-Za-z0-9_-]{4,30})(?![A-Za-z0-9_-])/gi,
    (m, kw, sep) => kw + sep + "[已脱敏]"
  );

  // 2. "加V / 加 V / 加+V / 加+v / 加我V / 加我 v / 加我V号" + 任意分隔 + 4-30 位账号
  r = r.replace(
    /加\s*[\+＋]?\s*我?\s*[Vv](?:号|信|微)?\s*[:：]?\s*[A-Za-z0-9_-]{4,30}/g,
    "加V: [已脱敏]"
  );

  // 3. 11 位中国大陆手机号 (带 +86 / 86- 前缀;也支持 138-0013-8000 横线/空格)
  r = r.replace(
    /(?:\+?\s*86[-\s]?)?1[3-9]\d(?:[\s-]?\d){8}/g,
    "[手机号已脱敏]"
  );

  // 4. 邮箱
  r = r.replace(
    /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g,
    "[邮箱已脱敏]"
  );

  // 5. URL / 域名 (排除 ai-hunter.app 自身)
  r = r.replace(
    /https?:\/\/(?!(?:[\w-]+\.)*ai-hunter\.app)[^\s)]+/gi,
    "[链接已脱敏]"
  );

  // 6. QQ 号 (5-12 位数字, 加前缀)
  r = r.replace(/qq\s*[:：]?\s*\d{5,12}/gi, "QQ: [已脱敏]");

  // 7. 座机 / Tel (Tel: +xxx-xxxxxxxx)
  r = r.replace(
    /(?:tel|phone|电话)\s*[:：]?\s*[\+\d][\d\-\s()]{6,20}/gi,
    "[电话已脱敏]"
  );

  return r;
}

// ============== LLM 二次脱敏 (v0.7.5.4+) ==============

/**
 * 用 LLM 二次脱敏 — 抓"软"联系方式痕迹 (HR 名字"加我微"/"私聊"/"联系 HR 张三" 等)
 *
 * 行为:
 *   1. 永远先跑 maskContactRule (规则兜底)
 *   2. 然后 try LLM llmChat,做"深度"脱敏(姓名/部门/电话描述等)
 *   3. LLM 失败 / 解析失败 → 降级到只跑规则脱敏 (不阻塞主流程)
 *
 * @param jd        JD 原文
 * @param llmChatFn 注入的 llmChat 函数 (默认从 @/lib/llm 导入,便于单测 mock)
 * @returns         脱敏后的 JD
 */
export async function llmMaskJd(
  jd: string,
  llmChatFn?: (
    system: string,
    user: string,
    opts: { jsonMode: boolean; maxTokens: number }
  ) => Promise<string>
): Promise<string> {
  if (!jd) return jd;

  // 第 1 步: 规则脱敏 (永远跑,作为兜底)
  const result = maskContactRule(jd);

  // 第 2 步: LLM 二次脱敏 (try/catch 降级)
  try {
    // 懒加载 llm,避免在测试/纯函数路径上 import 触发 init (要 OPENAI key)
    const { llmChat } =
      llmChatFn
        ? { llmChat: llmChatFn }
        : await import("@/lib/llm").then((m) => ({ llmChat: m.llmChat }));

    const SYSTEM = `你是隐私脱敏专家。识别 JD 文本里的"软"联系方式痕迹
(HR 姓名 + "联系我"/"加我" 描述、 "私聊" 提示、邮箱变体、社交媒体账号、地址变体等),
把它们替换成 [已脱敏]。其它内容保持原样。严格按 JSON Schema 输出,不要有 JSON 外的任何文字。`;

    const user = `请脱敏以下 JD 文本,只输出 JSON:
{
  "maskedJd": "脱敏后的完整 JD 文本"
}

JD 文本:
"""
${result.slice(0, 4000)}
"""`;

    const raw = await llmChat(SYSTEM, user, { jsonMode: true, maxTokens: 2500 });

    // 4 轮 JSON 解析 fallback (跟 llm.ts 内部一致,这里再补一道防御)
    const candidates = [
      raw,
      raw.replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1").trim(),
      raw.replace(/<think>[\s\S]*?<\/think>/g, "").trim(),
    ];
    for (const c of candidates) {
      try {
        const obj = JSON.parse(c);
        if (obj && typeof obj.maskedJd === "string" && obj.maskedJd.length > 0) {
          return obj.maskedJd;
        }
      } catch {
        // 继续下一个 candidate
      }
    }

    // 所有 JSON 解析失败,正则兜底: 抓 { "maskedJd": "..." } 的字符串值
    const m = raw.match(/"maskedJd"\s*:\s*"([\s\S]+?)"\s*[,}]/);
    if (m) {
      try {
        return JSON.parse(`"${m[1]}"`);
      } catch {
        // 兜底也失败, 用规则脱敏结果
      }
    }

    console.warn("[llmMaskJd] JSON 解析全失败,降级到规则脱敏");
    return result;
  } catch (e: any) {
    // LLM 调用失败 (限流/无 key/超时),降级到规则脱敏
    console.warn(`[llmMaskJd] LLM 调用失败,降级规则脱敏: ${e?.message || e}`);
    return result;
  }
}
