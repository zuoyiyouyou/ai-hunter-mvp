// AI Hunter · 登录守卫 (v0.7.7.5)
// 解决: 全站强制登录 (除了公开页面), 没 session_token + ai-hunter-user-id cookie → 跳 /login
//
// middleware 在请求到达 page/api 前跑, 拿得到 pathname
//
// 公开路径: /login, /change-password, /api/auth/* (login API 自身)
//           /jobs/[token] (T3.4 朋友圈招聘, 公开)
//           /_next/* (Next.js 静态资源)
//
// 决策 (Edge runtime 限制):
//   - middleware 跑在 Edge runtime, 不能用 node:crypto (HMAC 验证)
//   - 只检查 cookie 存在 (session_token 或 ai-hunter-user-id), 不做 HMAC 验证
//   - HMAC 验证留给 page/api 层的 getSession (Node runtime)
//   - 安全性: cookie 名字是公开的, 但 HMAC 需要 secret 才能伪造, 老 cookie 跟 v0.7.7.5 之前同
//   - 注: Edge runtime 也能用 Web Crypto API, 但 scrypt + createHmac 在 Edge 不可用

import { NextRequest, NextResponse } from "next/server";
// 2026-09-11 交接优化: 改引 auth-constants (纯常量无 node crypto 依赖, 消除 Edge Runtime warning)
import { COOKIE_NAMES } from "@/lib/auth-constants";

const PUBLIC_PATHS = [
  "/login",
  "/forgot-password",
  "/change-password",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/change-password",
  "/api/auth/forgot-password", // 2026-11-25: 忘记密码自助重置 (公开流程, 靠手机号+重置码鉴权)
  "/api/auth/reset-password", // 2026-11-25: 忘记密码自助重置 (公开流程, 靠手机号+重置码鉴权)
  "/api/auth/me",  // 2026-09-02 M5 P4 #2: 鉴权加固盲点修复 — usePermission client hook 拉, 走 route 内 requireExplicitUser fail-closed 校验
  "/api/extension/ingest", // 浏览器扩展回调 (2026-12-10: 端点内部鉴权 —— 扩展令牌 Bearer 或人的 session)
  "/api/extension/check-duplicate", // 2026-12-10: 扩展查重 (端点内部鉴权: 扩展令牌 dup:check scope)
  "/api/extension/token", // 2026-12-10: 扩展令牌签发 (端点内部鉴权: 账号密码 + 限速)
  "/api/resume/parse", // 2026-12-10: 扩展解析简历 (端点内部鉴权: 扩展令牌 resume:parse scope)
  "/api/feishu/webhook", // v0.7.57: 飞书 IM event webhook (飞书后台无 cookie, 必须放行)
  "/api/health", // v0.7.60: 健康检查 endpoint (nginx upstream + cron monitor 用, 无 cookie)
  "/api/favicon", // v0.8.7: 公开 favicon (浏览器 tab 图标, 无 cookie)
  "/favicon", // 2026-12-10: 前缀收窄成 "/favicon/" 后, 精确路径挪到这里 (行为等价)
  "/api/public/company-setting", // v0.8.7: 公开公司信息 (登录页背景/轮播/logo, 无 cookie)
  "/api/cron/caldav-sync", // v0.8.42: CalDAV 双向同步 cron (用 X-Cron-Secret 鉴权, 不需要 user cookie)
  "/api/cron/import-email-candidates", // v0.8.42: IMAP 简历邮箱自动入库 cron (用 X-Cron-Secret 鉴权)
  "/api/resume/redact", // v0.8.43: 简历脱敏 v1.0 (GET 元信息公开; POST/GET-history 在 route 内部鉴权)
  "/api/fcg-recommend", // v0.8.43: P1-2 AI 推荐报告 (GET 元信息公开; POST/[id] 在 route 内部鉴权)
  "/api/interview/ai-suggest", // v0.8.43: P1-7 飞书 AI 智能面试安排 (GET 元信息公开; POST 在 route 内部鉴权)
  "/api/cron/interview-ai-suggest", // v0.8.43: P1-7 cron 批处理 (用 X-Cron-Secret 鉴权, 走 systemd timer)
  "/api/agent/source", // v0.8.44 M4-1: AI 寻源 API (mac 端 wrapper script 调, 走 X-Cron-Secret)
  "/api/agent/greet",  // v0.8.44 M4-2: AI 打招呼 + 邀约话术 API (mac 端 wrapper script 调, 走 X-Cron-Secret)
  "/api/agent/followup", // v0.8.45 M4-3: AI 自动跟进 API (mac 端 wrapper script 调, 走 X-Cron-Secret)
  "/api/agent/im-trigger", // v0.8.46 M4-4: 飞书 IM 触发 API (mac 端 wrapper 拉老板私聊 + 调, 走 X-Cron-Secret)
  "/api/agent/source/ptc", // M5 Day 1 Upgrade: PTC 端点 (LLM 写 TS 代码组合 tool, 走 X-Cron-Secret)
  "/api/cron/xiaoyou-daily-report", // v0.8.50 M2-周#1: 小有日报 cron (5 角色早 8 点 P1 推送, 走 X-Cron-Secret)
  "/api/cron/xiaoyou-notebook", // v0.8.50 M2-周#2: 小有随手记 cron (一句话归档 + LLM 分类, 走 X-Cron-Secret, 飞书私聊/lh 端快记入口)
  "/api/cron/xiaoyou-email", // v0.8.50 M2-周#3: 小有触达邮件 cron (LLM 4 维生成邮件草稿, 落 Communication.email_draft, 走 X-Cron-Secret)
  "/api/cron/xiaoyou-weekly-report", // v0.8.50 M2-周#4: 小有周报 cron (6 维 7d 周报, 周五 17:00 推 P1, 走 X-Cron-Secret)
  "/api/admin/agent-trajectory", // M5 P2: 列表/统计 (X-Cron-Secret 旁路; route 内 admin 双鉴权)
  "/api/admin/agent-trajectory/stats", // M5 P2: 统计 (同上)
  "/api/agent/source/loop", // M5 P3-B: PTC LLM 闭环 (X-Cron-Secret 旁路, 跟 PTC 同款)
  "/api/admin/whoami", // M5 P2: 鉴权加固 whoami 端点 (X-Cron-Secret 旁路; route 内 withAuth 显式校验)
  "/api/cron/notify-task-due", // M5 P4 P2 (2026-09-02): 任务截止提醒 cron 端点 (X-Cron-Secret 旁路)
];

const PUBLIC_PREFIXES = [
  "/_next/",
  "/favicon/", // 2026-12-10: 加尾部 "/" 收成目录前缀。原 "/favicon" 会顺带匹配 "/faviconXYZ";
  "/api/fcg-recommend/", // v0.8.43: P1-2 AI 推荐报告 (route 内部鉴权 advisor+)
  "/api/interview/ai-suggest/", // v0.8.43: P1-7 飞书 AI 智能面试安排 (route 内部鉴权 advisor+)
  "/api/admin/agent-trajectory/", // M5 P2: 单链查询 [...traceId] 路径前缀匹配, X-Cron-Secret 旁路
];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // 公开路径直接放行
  for (const p of PUBLIC_PATHS) {
    if (pathname === p) return NextResponse.next();
  }
  for (const pre of PUBLIC_PREFIXES) {
    if (pathname.startsWith(pre)) return NextResponse.next();
  }

  // 2026-12-10: 扩展令牌撤销端点 (动态路径, PUBLIC_PATHS 是精确匹配 ⇒ 必须单独放行)
  //   放行范围严格锚定这一条路径; 端点内部自己鉴权 (扩展令牌本人或 admin),
  //   无凭据一律 401, 别人的令牌一律 403。
  if (/^\/api\/extension\/token\/[^/]+$/.test(pathname)) return NextResponse.next();

  // /api/job-share/[token]/* 和 /jobs/[token] 公开 (T3.4 朋友圈招聘)
  if (/^\/api\/job-share\/[^/]+/.test(pathname)) return NextResponse.next();
  if (/^\/jobs\/[^/]+/.test(pathname)) return NextResponse.next();
  // 2026-12-08 修复: /api/jobs/[token] 及 /api/jobs/[token]/apply 是公开投递 API,
  //   route 层本来就无鉴权 (设计意图: 候选人扫码无需登录), 但 middleware 只放行了
  //   /api/job-share/*, 漏掉 /api/jobs/* ⇒ 候选人打开分享页拿不到职位、提交投递 401。
  //   实测: 生产 GET /api/jobs/nonexistent-token → 401 "请先登录" (业务链路断)。
  //   放行范围严格限定这两个精确路径 (末尾锚定), token 是不可猜的 shareToken,
  //   且两个 route 内部都没有鉴权逻辑 —— 属于恢复既有设计, 不新增数据暴露面。
  //   ⚠️ 不要去掉末尾锚定: 否则将来 /api/jobs/ 下新增的任何路由会被一并放行。
  if (/^\/api\/jobs\/[^/]+$/.test(pathname)) return NextResponse.next();
  if (/^\/api\/jobs\/[^/]+\/apply$/.test(pathname)) return NextResponse.next();

  // 验证: session_token 优先, fallback ai-hunter-user-id (老 RoleSwitcher 兼容)
  // 2026-11-26 越权收口: 生产环境裸 cookie 明文可伪造, 只认 session_token
  //   (middleware 跑 Edge runtime, 不能 import @/lib/auth 的 node crypto, 故直接读 env)
  // 2026-11-26 口径对齐: dev 下 route 层 (lib/admin-auth.ts 的 hasExplicitCredentials)
  //   认 x-user-id header 与 ?userId= query, 但 middleware 只看 cookie ⇒ 这条
  //   "便于 curl / 服务间调用" 的调试路径在 API 上实际不可达 (实测 401)。
  //   现按同一口径补齐: 生产两种都不认, dev 两种都认。
  const sessionToken = req.cookies.get(COOKIE_NAMES.session)?.value;
  const userIdCookie = req.cookies.get(COOKIE_NAMES.userId)?.value;
  const plainAllowed = process.env.NODE_ENV !== "production";
  const headerUserId = req.headers.get("x-user-id");
  const queryUserId = req.nextUrl.searchParams.get("userId");
  // 2026-12-11: Authorization: Bearer 也要算"带了凭据"。
  //   外部 Agent 拿到的往往只是一个字符串, 塞进环境变量后怎么拼由对方脚本决定;
  //   有的拼 `Cookie: ai-hunter-session=$VAR`, 有的拼 `Authorization: Bearer $VAR`。
  //   middleware 只做"有没有带凭据"的粗筛, **真正的 HMAC 验签在 route 层**
  //   (Node runtime 的 lib/admin-auth.ts) —— 所以这里放行不等于放行权限,
  //   伪造的 token 到 route 层照样 401/403。
  const bearerRaw = req.headers.get("authorization") || "";
  const hasBearer = bearerRaw.replace(/^Bearer\s+/i, "").trim().length > 0;
  const hasSession =
    (sessionToken && sessionToken.length > 0) ||
    hasBearer ||
    (plainAllowed && userIdCookie && userIdCookie.length > 0) ||
    (plainAllowed && ((headerUserId && headerUserId.length > 0) || (queryUserId && queryUserId.length > 0)));

  if (!hasSession) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("from", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

// 排除静态资源 + Next.js 内部
export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (静态资源)
     * - _next/image (图片优化)
     * - favicon.ico
     * - public 文件夹
     * - api/cron/* (cron 端点, 自己用 X-Cron-Secret 鉴权, 不需要 user cookie)
     */
    "/((?!_next/static|_next/image|favicon.ico|public/|api/cron/).*)",
  ],
};
