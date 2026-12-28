// AI Hunter Connector · content script
// 职责: **只读**地抓当前页面的简历正文 + 三个关键字段 (姓名/手机/邮箱)。
//
// 铁律:
//   1. 只读 DOM, 绝不点击任何按钮 (拨号/聊一聊/打招呼/不合适 全都不碰)
//   2. 不做任何网络请求 (所有 API 调用都在 popup 里做)
//   3. 同源 iframe 里的正文也要抓 (脉脉的简历在 iframe 里)
//
// 2026-12-10 实机教训 (重要):
//   **不要把整页文本丢给服务端解析。**
//   猎聘简历页顶部有账号信息 ("猎场福利站 张伟 你好，张伟 我的主页…") ——
//   那是**我们自己的账号**, 不是候选人。整页送解析 ⇒ 解析器把"张伟"当成了候选人姓名,
//   页脚的 jubao@liepin.com (猎聘举报邮箱) 也被当成候选人邮箱。
//   ⇒ 现在只抓**简历正文块**, 并把导航/操作栏/页脚/账号区剔除。

(function () {
  const PLATFORMS = [
    { key: "liepin", host: "liepin.com", label: "猎聘" },
    { key: "maimai", host: "maimai.cn", label: "脉脉" },
    { key: "51job", host: "51job.com", label: "51job" },
  ];

  function detectPlatform(host) {
    for (const p of PLATFORMS) if (host.includes(p.host)) return p;
    return { key: "other", host: host, label: host };
  }

  function classOf(el) {
    if (!el) return "";
    const c = el.className;
    if (typeof c === "string") return c;
    if (c && typeof c.baseVal === "string") return c.baseVal; // SVG
    return (el.getAttribute && el.getAttribute("class")) || "";
  }

  // 简历正文的容器通常 class 里带 resume
  const RESUME_HINT = /resume/i;
  // 噪音块: 操作栏 / 右侧 IM 面板 / 导航 / 页脚 / 页头账号区 / 弹窗
  const NOISE_HINT =
    /(operation|action[-_]?wrap|statement|detail[-_]?right|resume[-_]?right|right[-_]?(wrap|bar|panel|side)|compass|quick[-_]?menu|breadcrumb|header|footer|nav|menu|toolbar|sidebar|popup|dialog|modal|banner|advert|sticky|float|share|scan|qrcode|login|account|anchor)/i;

  // ------------------------------------------------------------------
  // 姓名 / 手机 / 邮箱
  // ------------------------------------------------------------------

  /** 从一堆文本里抠出手机 */
  function pickPhone(text) {
    const m = /(?:^|[^\d])(1[3-9]\d{9})(?![\d])/.exec(text);
    return m ? m[1] : null;
  }

  // 平台自己/系统用的邮箱, 不是候选人的 —— 必须排掉。
  // 实测: 猎聘页脚有 "jubao@liepin.com" (举报邮箱), 早先的裸正则把它当成了候选人邮箱。
  const SYSTEM_MAIL =
    /(jubao|service|support|kefu|help|noreply|no-reply|webmaster|admin|hr|hrd|recruit|feedback|complaint|report|security)@/i;
  const PLATFORM_DOMAINS = ["liepin.com", "51job.com", "maimai.cn", "zhaopin.com", "zhipin.com", "kanzhun.com"];

  function pickEmail(text) {
    const all = text.match(/[\w.+-]+@[\w-]+\.[\w.-]{2,}/g) || [];
    const ok = all.filter((e) => {
      const local = (e.split("@")[0] || "").toLowerCase();
      const domain = (e.split("@")[1] || "").toLowerCase();
      if (SYSTEM_MAIL.test(e) || SYSTEM_MAIL.test(local + "@")) return false;
      if (PLATFORM_DOMAINS.some((d) => domain === d || domain.endsWith("." + d))) return false;
      return true;
    });
    return ok.length ? ok[0] : null;
  }

  /**
   * 从 DOM 里取候选人姓名。
   * 口径: class 里带 name 的短中文元素里, 取**字号最大**的那个。
   *   - 猎聘: h4.name (24px, 刘涛) —— 而账号名是 a.quick-menu-item.name (14px, 被 NOISE 命中排除)
   *   - 51job: .user_name_content (24px, 顾先生)
   */
  function pickNameFromDom() {
    let best = null;
    document.querySelectorAll("h1,h2,h3,h4,h5,strong,b,span,a,div,p").forEach((el) => {
      const c = classOf(el);
      if (!/name/i.test(c)) return;
      if (NOISE_HINT.test(c)) return;
      const t = (el.innerText || "").trim();
      if (!/^[一-龥]{2,4}$/.test(t)) return;
      const size = parseFloat(getComputedStyle(el).fontSize) || 0;
      if (!best || size > best.size) best = { text: t, size: size };
    });
    return best ? best.text : null;
  }

  /** 从简历正文文本里抠姓名 (DOM 取不到时的兜底) */
  function pickNameFromText(text) {
    const liepin = /(?:姓\s*名)\s*[:：]?\s*([一-龥]{2,4})/.exec(text);
    if (liepin) return liepin[1];
    return null;
  }

  // ------------------------------------------------------------------
  // 简历正文块
  // ------------------------------------------------------------------

  /** 把噪音节点从副本里剔掉, 再取文本 */
  function cleanBlock(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll("*").forEach((n) => {
      if (NOISE_HINT.test(classOf(n))) n.remove();
    });
    return (clone.innerText || clone.textContent || "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /** 找出某个文档 (主文档或同源 iframe) 里最外层的"简历正文块" */
  function resumeBlocksIn(doc) {
    const matched = [];
    doc.querySelectorAll("*").forEach((el) => {
      const c = classOf(el);
      if (!RESUME_HINT.test(c)) return;
      if (NOISE_HINT.test(c)) return;
      const t = (el.innerText || "").trim();
      if (t.length < 20) return;
      matched.push(el);
    });
    // 只保留最外层 (被别的匹配元素包含的就丢掉)
    return matched.filter((el) => !matched.some((o) => o !== el && o.contains(el)));
  }

  /** 从一个文档里取正文块文本 */
  function blocksTextOf(doc) {
    const parts = [];
    for (const b of resumeBlocksIn(doc)) {
      const t = cleanBlock(b);
      if (t && t.length >= 20) parts.push(t);
    }
    return parts;
  }

  /** 收集同源 iframe 的文本 (脉脉的简历正文在里面) */
  function collectFramesText() {
    const out = [];
    document.querySelectorAll("iframe").forEach((f) => {
      try {
        const doc = f.contentDocument;
        if (!doc || !doc.body) return;
        // iframe 里也优先取"简历正文块"; 取不到才退回整页
        const parts = blocksTextOf(doc);
        const t = (parts.length ? parts.join("\n\n") : doc.body.innerText || "")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        if (t) out.push(t);
      } catch (e) {
        /* 跨域 iframe 读不到, 忽略 */
      }
    });
    return out;
  }

  function collect() {
    const platform = detectPlatform(location.hostname);
    const frames = collectFramesText();

    // 1) 优先用"简历正文块" (主文档 + 同源 iframe)
    const blocks = resumeBlocksIn(document);
    let parts = blocksTextOf(document);
    let scope = "blocks";
    // 同源 iframe 的正文 (脉脉) 一并算进来
    for (const f of frames) {
      if (f && f.length >= 20) parts.push(f);
    }
    // 去重 (父子块可能产生重复段落)
    parts = parts.filter((p, i) => parts.indexOf(p) === i);

    // 2) 抓不到正文块 ⇒ 退回整页 (宁可多给, 也不能啥也没有)
    let fallback = false;
    if (!parts.length) {
      fallback = true;
      scope = "page";
      parts = [(document.body ? document.body.innerText : "")].concat(frames).filter(Boolean);
    }

    const text = parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();

    const domName = pickNameFromDom();
    const name = domName || pickNameFromText(text);

    return {
      ok: true,
      platform: platform.key,
      platformLabel: platform.label,
      url: location.href,
      title: document.title,
      text: text,
      textLength: text.length,
      phone: pickPhone(text),
      email: pickEmail(text),
      name: name,
      frameCount: frames.length,
      scope: scope,
      fallback: fallback,
      blockCount: blocks.length,
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "collect_resume") {
      try {
        sendResponse(collect());
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
      return true; // 异步响应
    }
    return false;
  });
})();
