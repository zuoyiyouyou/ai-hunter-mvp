// AI Hunter · 扩展端点的调用方身份解析 (2026-12-10)
//
// /api/extension/* 两类调用方:
//   1. **扩展令牌** (Authorization: Bearer aiext_xxx) —— 窄权限, 可过期可撤销
//   2. **人的会话** (Cookie: ai-hunter-session=...)    —— 原来的路径, 权限等同本人
//
// 优先级: 扩展令牌优先 (带了 Bearer 就按令牌判, 不再看 cookie)。
//
// 为什么要两种并存:
//   - 扩展**必须**有一种不依赖人的会话凭据的身份 (否则等于把人的会话密钥塞进扩展)
//   - 但人自己也要能调这些端点 (管理端、脚本、Agent 都用得到)
//   ⇒ 两条通道并存, 但**扩展令牌只能做 scopes 里那几件事**。

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { verifyExtensionToken, extractBearer, hasScope, type ExtensionScope } from "@/lib/extension-token";

export interface ExtensionCaller {
  kind: "agent-token" | "session";
  /** 扩展令牌 id / 用户 id */
  id: string;
  /** 展示用名字 */
  name: string;
  /** 扩展令牌 = 受限 scopes; 人的会话 = 全部 */
  scopes: ExtensionScope[] | "all";
}

export interface ExtensionAuthResult {
  ok: boolean;
  caller?: ExtensionCaller;
  response?: NextResponse;
}

/**
 * 解析调用方身份。
 * 失败返回 { ok:false, response } (401/403)，成功返回 { ok:true, caller }。
 */
export async function resolveExtensionCaller(req: NextRequest): Promise<ExtensionAuthResult> {
  // 1. 扩展令牌优先
  const bearer = extractBearer(req);
  if (bearer) {
    const v = await verifyExtensionToken(bearer);
    if (!v) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "invalid_token", message: "扩展令牌无效、已过期或已撤销" },
          { status: 401 },
        ),
      };
    }
    return { ok: true, caller: { kind: "agent-token", id: v.id, name: v.name, scopes: v.scopes } };
  }

  // 2. 人的会话
  try {
    const user = requireUser(req);
    return { ok: true, caller: { kind: "session", id: user.id, name: user.name, scopes: "all" } };
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) {
      return {
        ok: false,
        response: NextResponse.json(r.body, { status: r.status }),
      };
    }
    throw e;
  }
}

/**
 * 校验 scope。
 * 人的会话 (scopes === "all") 一律放行。
 */
export function requireScope(
  caller: ExtensionCaller,
  scope: ExtensionScope,
): NextResponse | null {
  if (caller.scopes === "all") return null;
  if (hasScope(caller.scopes, scope)) return null;
  return NextResponse.json(
    {
      error: "forbidden_scope",
      message: `该令牌没有 "${scope}" 权限 (已授予: ${caller.scopes.join(",") || "无"})`,
    },
    { status: 403 },
  );
}
