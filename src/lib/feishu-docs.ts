// AI Hunter 飞书云文档 (Docx) helper (v0.4 Phase 3, 2026-08-19 维护者拍板)
// 跟 src/lib/feishu-notify.ts (IM 通道) 解耦, 本模块直接调飞书 OpenAPI docx 端点
// 凭据从环境变量读取 (跟 feishu-notify.ts 复用, 同一个 App):
//   FEISHU_AI_HUNTER_APP_ID        必填 (飞书开放平台 → 自建应用)
//   FEISHU_AI_HUNTER_APP_SECRET    必填, 维护者提供
// 飞书 OpenAPI 参考:
//   https://open.feishu.cn/open-apis/docx/v1/documents
//   https://open.feishu.cn/open-apis/docx/v1/documents/{document_id}/blocks/{block_id}/children
//
// 实战铁律:
//   - 复用 getTenantAccessToken 缓存 (D-12 阶段 2 经验, 避免每个模块独立维护 token)
//   - 失败不抛, 返 { ok: false, error } (跟 sendNotify 风格一致, 业务方走 apiError)
//   - 单 batch 写 ≤ 50 blocks (飞书 docs API 限制)
//   - 单 block text ≤ 4000 字 (飞书 docs 限制, 实战经验值)
//   - 0 emoji (维护者 7/30 拍板 AI 风反例)
//   - 0 新依赖 (不装 lark-sdk, 用 fetch 直调飞书 OpenAPI, 跟 feishu-notify.ts 节奏一致)

const FEISHU_BASE = "https://open.feishu.cn/open-apis";

import { getTenantAccessToken } from "./feishu-notify";

// ============== 类型 ==============

export interface FeishuDocResult {
  ok: boolean;
  documentId?: string;
  docUrl?: string;
  error?: string;
}

/** 飞书 docs block (简化版, 仅支持 text block type 2) */
interface FeishuDocsBlock {
  block_type: number;
  text: {
    elements: Array<{
      text_run: { content: string };
    }>;
  };
}

// ============== 内部工具 ==============

/**
 * 把 markdown 内容拆成飞书 docs block 数组 (简化版, 一行一段 → 1 个 text block)
 *   - 不支持代码块/表格/图片 (跟 v0.4 PoC 简化一致)
 *   - 空行跳过
 *   - 长文本自动截断 (飞书 docs 单 block ≤ 4000 字, 实战经验值)
 */
function markdownToBlocks(md: string): FeishuDocsBlock[] {
  const lines = md.split("\n");
  const blocks: FeishuDocsBlock[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // 截断长文本 (单 block 4000 字, 实战经验值)
    const content = trimmed.length > 4000 ? trimmed.slice(0, 3990) + "..." : trimmed;
    blocks.push({
      block_type: 2, // 2 = text block
      text: {
        elements: [{ text_run: { content } }],
      },
    });
  }
  return blocks;
}

// ============== 主入口 ==============

/**
 * 创建飞书云文档 + 写内容
 *   1) POST /open-apis/docx/v1/documents 创建文档
 *   2) 拿到 documentId + url
 *   3) 把 markdown 转 blocks (一行一段 → 1 个 text block)
 *   4) POST /open-apis/docx/v1/documents/{documentId}/blocks/{documentId}/children 写内容
 *      (飞书 docs 根 blockId 通常 = documentId, 分批 ≤ 50 blocks/batch)
 *   5) 返 { ok, documentId, docUrl } 或 { ok: false, error }
 *
 *   失败不抛, 业务方走 apiError (D-12 阶段 1)
 */
export async function createFeishuDoc(opts: {
  title: string;
  content: string;
  folderToken?: string;
}): Promise<FeishuDocResult> {
  // 1) 拿 token (复用 feishu-notify 缓存)
  let token: string;
  try {
    token = await getTenantAccessToken();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `getTenantAccessToken 失败: ${msg}` };
  }

  // 2) 创建文档
  let documentId: string;
  let docUrl: string;
  try {
    const createRes = await fetch(`${FEISHU_BASE}/docx/v1/documents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        title: opts.title,
        ...(opts.folderToken ? { folder_token: opts.folderToken } : {}),
      }),
    });
    const createData = (await createRes.json()) as {
      code: number;
      msg: string;
      data?: { document?: { document_id: string; url?: string } };
    };
    if (createData.code !== 0 || !createData.data?.document?.document_id) {
      return {
        ok: false,
        error: `创建文档失败: code=${createData.code} msg=${createData.msg}`,
      };
    }
    documentId = createData.data.document.document_id;
    docUrl = createData.data.document.url || `https://feishu.cn/docx/${documentId}`;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `创建文档网络失败: ${msg}` };
  }

  // 3) 写内容 (根 blockId 通常 = documentId, 飞书 docs 约定)
  try {
    const blocks = markdownToBlocks(opts.content);
    if (blocks.length === 0) {
      return { ok: true, documentId, docUrl }; // 空文档也算成功
    }
    // 飞书 docs 单 batch 写 ≤ 50 blocks, 超了分批
    for (let i = 0; i < blocks.length; i += 50) {
      const batch = blocks.slice(i, i + 50);
      const writeRes = await fetch(
        `${FEISHU_BASE}/docx/v1/documents/${documentId}/blocks/${documentId}/children`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ children: batch }),
        }
      );
      const writeData = (await writeRes.json()) as { code: number; msg: string };
      if (writeData.code !== 0) {
        return {
          ok: false,
          error: `写内容失败: code=${writeData.code} msg=${writeData.msg}`,
        };
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `写内容网络失败: ${msg}` };
  }

  return { ok: true, documentId, docUrl };
}
