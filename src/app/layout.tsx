import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import "./globals.css";
// 设计系统 v2 (2026-11-26): 权威层, 在 globals.css 之后覆盖旧版本层
import "./design-system.css";
import "./screens.css";
// 批次二: 各业务域的页面级样式 (每个 worker 拥有一个文件, 互不重叠)
import "./pages/admin.css";
import "./pages/advisor.css";
import "./pages/ai.css";
import "./pages/components.css";
import "./pages/misc.css";
import "./pages/projects.css";
import "./pages/settings.css";
import { RootShell } from "@/components/RootShell";
import { PUBLIC_PATHS as PUBLIC_PATHS_SET } from "@/lib/public-paths";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getUserRoles } from "@/lib/user-roles";
import { verifySession, COOKIE_NAMES } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// v0.8.7: 动态 metadata — 短名/logo 从 CompanySetting 读
// build 时没 workspace 数据, fallback 到 "左宜右有" 静态 (2026-12-23 品牌切换)
export async function generateMetadata(): Promise<Metadata> {
  let shortName = "左宜右有";
  let faviconUrl = "/api/favicon";
  try {
    const cs = await prisma.companySetting.findFirst({
      select: { shortName: true, favicon: true },
    });
    if (cs?.shortName) shortName = cs.shortName;
    // favicon 走 /api/favicon route, 由 route.ts 解析 data URI
  } catch {}
  return {
    title: `${shortName} · 智能猎头管理系统`,
    description: "AI 原生 · 顾问/Leader/老板/Admin 四角色端 · 每个环节深度嵌入 AI",
    // v0.8.20.4: 强制 light scheme, 阻止 macOS Chrome 强制暗色渲染
    other: {
      "color-scheme": "light only",
    },
    icons: {
      icon: [{ url: faviconUrl, type: "image/png" }],
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // 允许缩放 (WCAG 1.4.4)：视觉障碍用户需要能放大
  maximumScale: 5,
};

// v0.7.7.5: 这些路径不强制登录 (公开或登录页本身)
// 清单单一来源在 src/lib/public-paths.ts —— RootShell 也用它判断是否套骨架,
// 两处各写一份必然漂移(之前就漏了 /forgot-password, 导致该页顶着侧边栏)。
const PUBLIC_PATHS = PUBLIC_PATHS_SET;

// v0.7.50.3: layout 用了 cookies() + prisma, 必须 force dynamic, build 时不预渲染
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const pathname = cookieStore.get("next-url")?.value ?? ""; // 简化: 不读 pathname, 总是走 AppShell, 在 page level 各自 redirect

  // v0.7.7.5: 登录守卫 — 没 session_token 且没 ai-hunter-user-id cookie → 跳 /login
  // 兼容老 cookie (admin RoleSwitcher 切角色) 跟新 session_token
  // 公开页面: /login, /change-password, /jobs/[token] 公开朋友圈招聘
  const sessionToken = cookieStore.get(COOKIE_NAMES.session)?.value;
  const userIdCookie = cookieStore.get(COOKIE_NAMES.userId)?.value;
  const hasValidSession = verifySession(sessionToken) || (userIdCookie && userIdCookie.length > 0);

  // 注意: layout 不知道当前 pathname (server component), 守卫在 page level 做
  // 简化: 总是渲染 children, page 自己 redirect
  // 2026-11-26 strict: 生产环境无有效 HMAC session ⇒ null (null 传下去 = 未登录态,
  //   公开页如 /login 正常渲染; 受保护页由 page 自己做 401 / redirect)
  const session = await getSessionFromCookiesAsync();

  // 2026-12-15: 侧栏按「用户拥有的全部角色并集」生成 —— 角色从数据库读 (UserRole + User.role)
  let roles: string[] = [];
  if (session) {
    try {
      roles = await getUserRoles(session.id);
    } catch {
      roles = [session.role];
    }
  }

  // 2026-12-08 (第三批 · 性能): 删除「拿进行中项目给 sidebar 用」的查询。
  //   原实现在【每个页面请求】(含 /login) 都跑一次 prisma.project.findMany,
  //   但产出的 activeProjects 传给了 RootShell —— 而 RootShell 的参数解构里
  //   【只有 children 和 session】, activeProjects 只在类型里声明着 (还标了 @deprecated),
  //   从未被消费 ⇒ 这次查询的产物被完整丢弃。
  //   ⇒ 不是"加缓存"的问题, 是这条查询根本不该跑。删除后全站每次页面渲染 -1 次 DB 往返。

  return (
    <html lang="zh-CN" className="app-canvas-html">
      <head>
        {/* v0.8.20.3: 用 <style> 块 + !important 强制背景
            之前 inline style 被 Chrome 系统级 / 浏览器扩展 / 主题 user stylesheet 覆盖
            (用户反馈蓝紫渐变, 怀疑是 prefers-color-scheme dark + Chrome accent-color)
            v2 (2026-11-26): 画布色改为设计系统 token --ds-canvas(暖白),
            白色留给卡片面 —— 这样卡片不靠边框也能有层次。 */}
        <style
          dangerouslySetInnerHTML={{
            __html: `
              /* v0.8.29: 增强白底兜底, 加 background-image: none 防 Chrome 暗色模式渐变注入
                 (v0.8.20.3 已有 background: #ffffff !important, 仍被 macOS Chrome 强制暗色污染) */
              html, body, html body, body {
                background: var(--ds-canvas) !important;
                background-color: var(--ds-canvas) !important;
                background-image: none !important;
              }
              html { color-scheme: light !important; }
            `,
          }}
        />
      </head>
      <body className="app-canvas-body">
        <a href="#main-content" className="h-skip-link">
          跳到主内容
        </a>
        <RootShell session={session ?? undefined} roles={roles}>{children}</RootShell>
      </body>
    </html>
  );
}
