// AI Hunter · MCP Endpoint v0.1
// 单端点 /api/mcp — 包装 10 个 AI 工具 (D1 #1-#10) 为 MCP tools
// 协议: MCP Streamable HTTP (GET/POST/DELETE), 底层 SSE streaming
// 鉴权: admin only
//   - 生产 (NODE_ENV=production): 只认 HMAC session cookie (ai-hunter-session)
//   - 开发 (NODE_ENV=development): 额外接受 x-user-id header / ?userId= query
//   (2026-11-26 越权收口: 生产端的 header 通道已关闭, 旧的 "x-user-id: u-9" 声明会让客户端必然 403)
//
// 客户端配置示例 (Cursor / Claude Desktop / MiniMax Code / ai-hunter):
//   - URL:    https://aihunter.example.com/api/mcp
//   - Header: Cookie: ai-hunter-session=<HMAC session token>
//
// 完整配置指南: docs/mcp-client-setup.md

import { NextRequest } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { getUserRoles } from "@/lib/user-roles";
import { getOrCreateMcpTransport, listRegisteredTools, getMcpPoolSize } from "@/lib/mcp-server";

export const runtime = "nodejs"; // MCP SDK 需要 Node.js (不是 edge)
export const dynamic = "force-dynamic"; // SSE streaming 必须 dynamic
// 关键: maxDuration 设大点,LLM 调用 (parse_jd / offer_advisor 等) 会长达 60-180s
export const maxDuration = 300; // 5 分钟,覆盖所有 tool 最长 LLM 调用

// ============== 鉴权 middleware ==============

/**
 * 2026-12-31: 鉴权从「admin only」放宽到「admin / leader」。
 *   工具注册层会按角色裁剪 (leader 只拿 14 个业务工具, 财务与运维类不给),
 *   所以这里只判断「能不能接入 MCP」, 不再一刀切要求 admin。
 *   返回 role 供 handleMcp / ?info=1 决定注册哪些工具。
 */
const MCP_ALLOWED_ROLES = new Set(["admin", "leader"]);

async function authGuard(req: NextRequest): Promise<{ user: { id: string; role: string; name?: string } } | Response> {
  try {
    const user = requireUser(req);
    // 多角色: UserRole 表 + User.role 兜底; 取并集里有没有 admin / leader
    let roles: string[] = [];
    try {
      roles = await getUserRoles(user.id);
    } catch {
      roles = [user.role];
    }
    const hit = roles.find((r) => MCP_ALLOWED_ROLES.has(r));
    if (!hit) {
      return new Response(
        JSON.stringify({
          error: "forbidden",
          message: "该操作需要管理员（admin）或主管（leader）角色；当前账号未持有",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }
    return { user: { id: user.id, role: hit, name: (user as any).name } };
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) {
      return new Response(JSON.stringify(r.body), {
        status: r.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw e;
  }
}

// ============== 通用 handler: 委托给 transport.handleRequest ==============

type McpCaller = { id: string; role: string; name?: string };

async function handleMcp(req: NextRequest, user?: McpCaller): Promise<Response> {
  // 1. 鉴权 (并把身份带下去 —— 2026-12-04 第二批-b)
  //    工具直连 prisma、绕过 HTTP 路由的 workspace 隔离, 必须靠调用方身份做服务端裁定。
  let caller = user;
  if (!caller) {
    const auth = await authGuard(req);
    if (auth instanceof Response) return auth;
    caller = auth.user;
  }

  // 2. 拿/创 transport (按 mcp-session-id header 分发)
  const sessionId = req.headers.get("mcp-session-id");
  const transport = getOrCreateMcpTransport(sessionId, {
    id: caller.id,
    role: caller.role,
    name: caller.name,
  });
  return transport.handleRequest(req);
}

// ============== Route handlers ==============

/** GET /api/mcp — 客户端建立 SSE stream (server→client 通知), 或 ?info=1 返元信息 */
export async function GET(req: NextRequest) {
  return handleGetWithOptionalInfo(req);
}

/** POST /api/mcp — 客户端发 tool call (client→server 消息) */
export async function POST(req: NextRequest) {
  return handleMcp(req);
}

/** DELETE /api/mcp — 关闭 session */
export async function DELETE(req: NextRequest) {
  return handleMcp(req);
}

// ============== 调试端点: ?info=1 列出已注册 tools (无需 admin) ==============

/**
 * GET /api/mcp?info=1 — 列出 10 个 tool 名称 + 描述 (dev/健康检查用)
 * 常规 GET (无 ?info) 仍然走 transport (建立 SSE stream)
 *
 * 2026-12-04 安全收口: 原实现里 ?info=1 分支在 authGuard **之前** return,
 *   ⇒ 无鉴权即可拿到完整 tool 清单 + 版本 + 鉴权方式说明 + docs 路径。
 *   改为先过 authGuard (admin only), 与 POST/DELETE 口径一致。
 *   内部无调用方依赖它免鉴权 (只有 tests/mcp-server.test.mjs 的一个 dev 用例, 已同步更新)。
 */
async function handleGetWithOptionalInfo(req: NextRequest): Promise<Response> {
  // 1. 鉴权 (与 handleMcp 一致; 2026-12-04 起 ?info=1 也要鉴权)
  const auth = await authGuard(req);
  if (auth instanceof Response) return auth;
  const caller = auth.user;

  const url = new URL(req.url);
  if (url.searchParams.get("info") === "1") {
    // 2026-12-31: 按调用方角色返回可见工具 (leader 只看到 14 个)
    const tools = listRegisteredTools(caller.role);
    return new Response(
      JSON.stringify(
        {
          ok: true,
          server: "ai-hunter",
          version: "0.7.0",
          toolCount: tools.length,
          role: caller.role,
          tools,
          // 提示客户端怎么连
          endpoint: "/api/mcp",
          // 2026-11-26 越权收口后, 生产只认 HMAC session cookie;
          //   x-user-id header 仅在 NODE_ENV=development 生效 —— 别再让客户端按 header 配 (生产必然 403)
          authHeader: "Cookie: ai-hunter-session=<HMAC session token>",
          authHeaderDevOnly: "x-user-id: u-9 (仅 NODE_ENV=development 生效)",
          docs: "/docs/mcp-client-setup.md",
        },
        null,
        2
      ),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    );
  }
  return handleMcp(req);
}
