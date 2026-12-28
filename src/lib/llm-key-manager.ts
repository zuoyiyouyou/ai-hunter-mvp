// AI Hunter · LLM Key 管理器 (D1 工具 #10)
// 规格: 7-ai-tools-spec/10-llm-settings-panel.md
//
// 提供:
//   - encryptKey / decryptKey            (包装 src/lib/crypto.ts)
//   - createLLMProvider/Model/Key        (CRUD)
//   - rotateLLMKey                       (轮换)
//   - getActiveLLMKey                    (按 priority 选 + 验证 decrypt)
//   - trackUsage                         (写 LLMUsage + 触发 80%/95% 告警)
//   - getUsageSnapshot                   (实时用量 + 配额余量)
//
// 关键约束:
//   - 绝不返明文 (key 加密入库,只返 keyHint)
//   - AES-256-GCM (用 src/lib/crypto.ts,不重写)
//   - 80%/95% 配额告警 推飞书 (用 src/lib/feishu-notify.ts)

import { prisma } from "@/lib/prisma";
import { encrypt, decrypt, getKeyHint } from "@/lib/crypto";
import { sendNotifyCard } from "@/lib/feishu-notify";
import { tierForProvider } from "@/lib/llm-tier";
// 2026-12-10: 取池口径 (每个 provider 只取默认模型 + 同 provider 内重复 key 去重)
import { selectPoolModelIds, dedupeKeysByCipher } from "@/lib/llm-pool-select";

// ============== 加密 (包装 crypto.ts) ==============

/** 加密 API Key,返回 base64 密文 (给 DB 存) */
export function encryptKey(plaintext: string): string {
  if (!plaintext || typeof plaintext !== "string") {
    throw new Error("encryptKey: plaintext 必须是非空字符串");
  }
  return encrypt(plaintext);
}

/** 解密 API Key (内部用,绝不在 API response 返明文) */
export function decryptKey(ciphertext: string): string {
  if (!ciphertext || typeof ciphertext !== "string") {
    throw new Error("decryptKey: ciphertext 必须是非空字符串");
  }
  return decrypt(ciphertext);
}

// ============== Provider CRUD ==============

export type ApiFormat = "openai_compatible" | "anthropic_native" | "custom";

export interface CreateProviderInput {
  name: string;
  displayName: string;
  apiFormat: ApiFormat | string;
  baseURL?: string | null;
  description?: string | null;
  iconUrl?: string | null;
  workspaceId?: string | null;
}

export async function createLLMProvider(input: CreateProviderInput) {
  if (!input.name || !input.displayName) {
    throw new Error("createLLMProvider: name 和 displayName 必填");
  }
  if (!["openai_compatible", "anthropic_native", "custom"].includes(input.apiFormat)) {
    throw new Error(
      `createLLMProvider: apiFormat 必须是 openai_compatible / anthropic_native / custom, 当前 ${input.apiFormat}`
    );
  }
  return prisma.lLMProvider.create({
    data: {
      name: input.name,
      displayName: input.displayName,
      apiFormat: input.apiFormat,
      baseURL: input.baseURL || null,
      description: input.description || null,
      iconUrl: input.iconUrl || null,
      workspaceId: input.workspaceId || null,
    },
  });
}

export async function listLLMProviders(opts: { workspaceId?: string | null; includeInactive?: boolean } = {}) {
  return prisma.lLMProvider.findMany({
    where: {
      ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
      ...(opts.includeInactive ? {} : { isActive: true }),
    },
    orderBy: { createdAt: "asc" },
    include: {
      models: {
        where: opts.includeInactive ? undefined : { isActive: true },
        orderBy: { createdAt: "asc" },
        include: {
          keys: {
            where: opts.includeInactive ? undefined : { isActive: true },
            orderBy: { priority: "asc" },
            select: {
              id: true, role: true, priority: true, keyHint: true,
              isActive: true, isDead: true, deadReason: true,
              quotaMonthlyTokens: true, usedTokens: true,
              lastUsedAt: true, lastErrorAt: true, note: true,
              createdAt: true, updatedAt: true,
              // ⚠️ 故意不返 keyCipher
            },
          },
        },
      },
    },
  });
}

// v0.8.17: Provider 启停切换 (D2 扩展, 修 src/app/admin/llm-settings/page.tsx:482 TODO)
export async function toggleLLMProviderActive(
  providerId: string,
  isActive: boolean
): Promise<{ providerId: string; isActive: boolean; cascadedModels: number; cascadedKeys: number }> {
  if (!providerId) throw new Error("providerId 必填");
  if (typeof isActive !== "boolean") throw new Error("isActive 必须是 boolean");

  // 1) 切 provider
  const provider = await prisma.lLMProvider.update({
    where: { id: providerId },
    data: { isActive },
    select: { id: true, isActive: true },
  });

  // 2) 级联: 关掉时, models + keys 也跟着关 (避免空 provider 但 key 还活)
  //   开 provider 时, models + keys 不自动开 (要 admin 单独决定, 防止 "开一个 provider 突然冒一堆 key")
  let cascadedModels = 0;
  let cascadedKeys = 0;
  if (!isActive) {
    const modelsResult = await prisma.lLMModel.updateMany({
      where: { providerId, isActive: true },
      data: { isActive: false },
    });
    const keysResult = await prisma.lLMKey.updateMany({
      where: { model: { providerId }, isActive: true },
      data: { isActive: false },
    });
    cascadedModels = modelsResult?.count || 0;
    cascadedKeys = keysResult?.count || 0;
  }

  return {
    providerId: provider.id,
    isActive: provider.isActive,
    cascadedModels,
    cascadedKeys,
  };
}

// ============== Model CRUD ==============

export interface CreateModelInput {
  providerId: string;
  name: string;
  displayName: string;
  description?: string | null;
  contextWindow?: number;
  supportsJson?: boolean;
  supportsStream?: boolean;
  supportsTools?: boolean;
  hasThinking?: boolean;
  defaultTemperature?: number | null;
  defaultMaxTokens?: number | null;
  useCases?: string[] | null;
  isDefault?: boolean;
}

export async function createLLMModel(input: CreateModelInput) {
  if (!input.providerId || !input.name || !input.displayName) {
    throw new Error("createLLMModel: providerId, name, displayName 必填");
  }
  // 1 个 provider 内只能 1 个 default — 先 clear 其他的
  if (input.isDefault) {
    await prisma.lLMModel.updateMany({
      where: { providerId: input.providerId, isDefault: true },
      data: { isDefault: false },
    });
  }
  return prisma.lLMModel.create({
    data: {
      providerId: input.providerId,
      name: input.name,
      displayName: input.displayName,
      description: input.description || null,
      contextWindow: input.contextWindow ?? 8192,
      supportsJson: input.supportsJson ?? true,
      supportsStream: input.supportsStream ?? true,
      supportsTools: input.supportsTools ?? false,
      hasThinking: input.hasThinking ?? false,
      defaultTemperature: input.defaultTemperature ?? 0.3,
      defaultMaxTokens: input.defaultMaxTokens ?? 4000,
      useCases: input.useCases ? JSON.stringify(input.useCases) : null,
      isDefault: input.isDefault ?? false,
    },
  });
}

export async function listLLMModels(opts: { providerId?: string } = {}) {
  return prisma.lLMModel.findMany({
    where: opts.providerId ? { providerId: opts.providerId } : undefined,
    orderBy: [{ providerId: "asc" }, { createdAt: "asc" }],
    include: {
      provider: { select: { id: true, name: true, displayName: true, apiFormat: true, baseURL: true } },
      keys: {
        orderBy: { priority: "asc" },
        select: {
          id: true, role: true, priority: true, keyHint: true,
          isActive: true, isDead: true, quotaMonthlyTokens: true, usedTokens: true,
          lastUsedAt: true, note: true,
        },
      },
    },
  });
}

// ============== Key CRUD ==============

export interface CreateKeyInput {
  modelId: string;
  plaintext: string;  // 明文,这里会加密
  role?: string;      // primary / secondary / tertiary (默认 primary)
  priority?: number;  // 1 = 最高 (默认 100)
  quotaMonthlyTokens?: number | null;
  note?: string | null;
  createdById?: string | null;
}

export async function createLLMKey(input: CreateKeyInput) {
  if (!input.modelId) throw new Error("createLLMKey: modelId 必填");
  if (!input.plaintext) throw new Error("createLLMKey: plaintext 必填");

  const cipher = encryptKey(input.plaintext);
  const hint = getKeyHint(input.plaintext);

  return prisma.lLMKey.create({
    data: {
      modelId: input.modelId,
      keyCipher: cipher,
      keyHint: hint,
      role: input.role || "primary",
      priority: input.priority ?? 100,
      quotaMonthlyTokens: input.quotaMonthlyTokens ?? null,
      note: input.note || null,
      createdById: input.createdById || null,
      lastResetMonth: new Date().getMonth() + 1,  // 1-12
    },
    select: {
      id: true, modelId: true, role: true, priority: true, keyHint: true,
      quotaMonthlyTokens: true, usedTokens: true, isActive: true,
      lastUsedAt: true, note: true, createdAt: true,
    },
  });
}

export async function listLLMKeys(opts: { modelId?: string; includeInactive?: boolean } = {}) {
  return prisma.lLMKey.findMany({
    where: {
      ...(opts.modelId ? { modelId: opts.modelId } : {}),
      ...(opts.includeInactive ? {} : { isActive: true }),
    },
    orderBy: { priority: "asc" },
    select: {
      // ⚠️ 绝不返 keyCipher / plaintext
      id: true, modelId: true, role: true, priority: true, keyHint: true,
      quotaMonthlyTokens: true, usedTokens: true, lastResetMonth: true,
      isActive: true, isDead: true, deadReason: true,
      lastUsedAt: true, lastErrorAt: true, lastErrorMsg: true, note: true,
      createdAt: true, updatedAt: true,
      model: {
        select: {
          id: true, name: true, displayName: true,
          provider: { select: { id: true, name: true, displayName: true, apiFormat: true } },
        },
      },
    },
  });
}

export interface UpdateKeyInput {
  role?: string;
  priority?: number;
  quotaMonthlyTokens?: number | null;
  isActive?: boolean;
  note?: string | null;
}

/** 批量改 priority (拖拽排序用) */
export async function reorderLLMKeys(orders: { keyId: string; priority: number }[]) {
  if (!Array.isArray(orders) || orders.length === 0) return { updated: 0 };
  // 事务批量更新
  const updates = await prisma.$transaction(
    orders.map((o) =>
      prisma.lLMKey.update({
        where: { id: o.keyId },
        data: { priority: o.priority },
        select: { id: true, priority: true },
      })
    )
  );
  return { updated: updates.length, keys: updates };
}

export async function updateLLMKey(keyId: string, input: UpdateKeyInput) {
  return prisma.lLMKey.update({
    where: { id: keyId },
    data: {
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.quotaMonthlyTokens !== undefined ? { quotaMonthlyTokens: input.quotaMonthlyTokens } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
    select: {
      id: true, modelId: true, role: true, priority: true, keyHint: true,
      quotaMonthlyTokens: true, usedTokens: true, isActive: true, isDead: true,
      note: true, updatedAt: true,
    },
  });
}

export async function deleteLLMKey(keyId: string) {
  return prisma.lLMKey.delete({ where: { id: keyId }, select: { id: true } });
}

/** 轮换 key (用新 plaintext 替换) */
export async function rotateLLMKey(keyId: string, newPlaintext: string) {
  if (!newPlaintext) throw new Error("rotateLLMKey: newPlaintext 必填");
  const cipher = encryptKey(newPlaintext);
  const hint = getKeyHint(newPlaintext);

  // 验证 decrypt 成功 (写库前自检)
  const verified = decryptKey(cipher);
  if (verified !== newPlaintext) {
    throw new Error("rotateLLMKey: 加密/解密自检失败 (key 损坏或环境不匹配)");
  }

  return prisma.lLMKey.update({
    where: { id: keyId },
    data: {
      keyCipher: cipher,
      keyHint: hint,
      isDead: false,
      deadReason: null,
      lastErrorAt: null,
      lastErrorMsg: null,
    },
    select: {
      id: true, keyHint: true, modelId: true, role: true, priority: true,
      isActive: true, isDead: true, updatedAt: true,
    },
  });
}

// ============== 活跃 Key 选取 ==============

export interface ActiveKey {
  id: string;
  modelId: string;
  modelName: string;
  providerName: string;
  apiFormat: string;
  baseURL: string | null;
  plaintext: string;  // 已 decrypt (内部用,绝不返 API)
  keyHint: string;
  priority: number;
  /** 2026-12-08 新增: 该 key 在 DB 里的 isDead 状态 (只有 getAllLLMKeysByName 会填) */
  isDead?: boolean;
  /**
   * 2026-12-10 新增: 供给源分层 (0=主力, 1=灾备)。
   *
   * 由 provider 派生 (见 src/lib/llm-tier.ts) —— 同一个 provider 下的多把 key 是平级
   * failover, 不同 provider 之间才是主力 vs 灾备。
   * 用途: SmartFailover 选 key 时**先按 tier 分层, 只在最低可用层内比健康分**,
   *   否则"从没失败过的灾备 key"会因为健康分虚高而抢走主流量 (详见 llm-tier.ts 头部)。
   */
  tier?: number;
}

/**
 * 按 priority 选最优先的活跃 key,并验证 decrypt 成功
 * - 跳过 isActive=false / isDead=true
 * - 跳过 quota 用尽 (>100% 视为用尽)
 * - 跳过 decrypt 失败的 (会 mark dead + 跳过)
 */
export async function getActiveLLMKey(modelId: string): Promise<ActiveKey | null> {
  const candidates = await prisma.lLMKey.findMany({
    where: { modelId, isActive: true, isDead: false },
    orderBy: { priority: "asc" },
    include: {
      model: {
        select: {
          name: true, displayName: true,
          provider: { select: { name: true, displayName: true, apiFormat: true, baseURL: true } },
        },
      },
    },
  });

  for (const k of candidates) {
    // 配额检查 (null = 未知,跳过检查)
    if (k.quotaMonthlyTokens && k.quotaMonthlyTokens > 0) {
      if (k.usedTokens >= k.quotaMonthlyTokens) continue;  // 用尽
    }
    // decrypt 验证
    try {
      const plaintext = decryptKey(k.keyCipher);
      return {
        id: k.id,
        modelId: k.modelId,
        modelName: k.model.name,
        providerName: k.model.provider.name,
        apiFormat: k.model.provider.apiFormat,
        baseURL: k.model.provider.baseURL,
        plaintext,
        keyHint: k.keyHint,
        priority: k.priority,
      };
    } catch (e: any) {
      // decrypt 失败 → mark dead (不静默吞)
      await prisma.lLMKey.update({
        where: { id: k.id },
        data: { isDead: true, deadReason: `decrypt failed: ${e?.message?.slice(0, 100)}` },
      });
      continue;
    }
  }
  return null;
}

/**
 * v0.8.15 新增: 按 model NAME (e.g. "MiniMax-M3") 选最优先的活跃 key
 * 先查 LLMModel.name → id, 再走 getActiveLLMKey
 * - 用于 llm.ts 这种只知道 model name 的场景
 */
export async function getActiveLLMKeyByName(modelName: string): Promise<ActiveKey | null> {
  const model = await prisma.lLMModel.findFirst({
    where: { name: modelName, isActive: true },
  });
  if (!model) return null;
  return getActiveLLMKey(model.id);
}

/**
 * v0.8.22 M1.6 D-2 新增: 按 modelId 取所有 active + alive 的 keys (按 priority 排序, decrypt 成功)
 * - 跟 getActiveLLMKey 区别: 返回 array, 不只返最优先的 1 个
 * - 用于 llm-pool 加载多 key failover 链 (D-2 决策点: getActiveLLMKeyByName 只返 1 个 key 断 failover)
 * - decrypt 失败仍 mark dead + 跳过 (跟 getActiveLLMKey 行为一致)
 * - 配额用尽 (>100%) 也跳过
 */
export async function getActiveLLMKeys(modelId: string): Promise<ActiveKey[]> {
  const candidates = await prisma.lLMKey.findMany({
    where: { modelId, isActive: true, isDead: false },
    orderBy: { priority: "asc" },
    include: {
      model: {
        select: {
          name: true, displayName: true,
          provider: { select: { name: true, displayName: true, apiFormat: true, baseURL: true } },
        },
      },
    },
  });

  const out: ActiveKey[] = [];
  for (const k of candidates) {
    // 配额检查 (null = 未知,跳过检查)
    if (k.quotaMonthlyTokens && k.quotaMonthlyTokens > 0) {
      if (k.usedTokens >= k.quotaMonthlyTokens) continue;  // 用尽
    }
    // decrypt 验证
    try {
      const plaintext = decryptKey(k.keyCipher);
      out.push({
        id: k.id,
        modelId: k.modelId,
        modelName: k.model.name,
        providerName: k.model.provider.name,
        apiFormat: k.model.provider.apiFormat,
        baseURL: k.model.provider.baseURL,
        plaintext,
        keyHint: k.keyHint,
        priority: k.priority,
        tier: tierForProvider(k.model.provider.name),
      });
    } catch (e: any) {
      // decrypt 失败 → mark dead (不静默吞, 跟 getActiveLLMKey 一致)
      await prisma.lLMKey.update({
        where: { id: k.id },
        data: { isDead: true, deadReason: `decrypt failed: ${e?.message?.slice(0, 100)}` },
      });
      // 不 push, 跳过
    }
  }
  return out;
}

/**
 * v0.8.22 M1.6 D-2 新增: 按 model NAME 选所有 active keys
 * - 跟 getActiveLLMKeyByName 区别: 返回 array
 * - 用于 llm-pool.ts 初始化 clientPool (M1.6 unlock 改)
 */
export async function getActiveLLMKeysByName(modelName: string): Promise<ActiveKey[]> {
  const model = await prisma.lLMModel.findFirst({
    where: { name: modelName, isActive: true },
  });
  if (!model) return [];
  return getActiveLLMKeys(model.id);
}

/**
 * 2026-12-08 新增: 取该 model 下**所有** active key, 含 isDead=true 的。
 *
 * 为什么需要:
 *   LLMKey.isDead 是「上一次 failover 时写下的历史状态」, 不是「当前真实可用性」。
 *   2026-12-08 生产事故: 库把 PRIMARY 标 dead=true 但它实际可用, 把 SECONDARY 标
 *   dead=false 但它实际 429 —— 而 getActiveLLMKeys 只取 isDead=false
 *   ⇒ 池里只剩那把已挂的 key ⇒ 全站 LLM 502 "no active keys", 且无任何告警。
 *
 * 用途: llm-pool 在「一把活 key 都没有」时, 用这个接口把被标 dead 的 key 也拉回来
 *   逐个实测, 能用的复活并复位 DB 标记 (见 llm-pool.ts 的 probeDeadKeysAsync)。
 *   —— 兜底「标记与实际不符」这类静默故障。
 */
export async function getAllLLMKeysByName(modelName: string): Promise<ActiveKey[]> {
  const model = await prisma.lLMModel.findFirst({
    where: { name: modelName, isActive: true },
  });
  if (!model) return [];
  const candidates = await prisma.lLMKey.findMany({
    where: { modelId: model.id, isActive: true },
    orderBy: { priority: "asc" },
    include: {
      model: {
        select: {
          name: true, displayName: true,
          provider: { select: { name: true, displayName: true, apiFormat: true, baseURL: true } },
        },
      },
    },
  });
  const out: ActiveKey[] = [];
  for (const k of candidates) {
    try {
      const plaintext = decryptKey(k.keyCipher);
      out.push({
        id: k.id,
        modelId: k.modelId,
        modelName: k.model.name,
        providerName: k.model.provider.name,
        apiFormat: k.model.provider.apiFormat,
        baseURL: k.model.provider.baseURL,
        plaintext,
        keyHint: k.keyHint,
        priority: k.priority,
        isDead: k.isDead,
        tier: tierForProvider(k.model.provider.name),
      });
    } catch {
      // decrypt 失败 ⇒ 这把 key 真的不可用, 不进候选
    }
  }
  return out;
}

// ============== 跨模型 (跨供给源) 取 key ==============

/**
 * 取【所有供给源的默认模型】下的所有 active key —— 跨模型、跨供给源。
 *
 * 为什么要这个 (2026-12-10 接 magpie 灾备):
 *   原来的 getActiveLLMKeysByName(MODEL) 是**按模型名**取单个模型下的 key,
 *   而 MODEL 是全局常量 (MiniMax-M3.1-Flash) ⇒ 池里永远只有 MiniMax 的 key,
 *   第二个供给源接不进来。
 *
 * 行为:
 *   - **每个 provider 只取它的默认模型** (isDefault)。这一条是 2026-12-10 的
 *     事故修复: 生产 DB 里 minimax 挂着两个 active 模型行 (M3 / M3.1-Flash),
 *     遗留行下面挂的还是同一把 key 的重复登记, 跨模型取全池会让主力层
 *     改用旧模型 MiniMax-M3 发请求 ⇒ json_object 输出被 <think> 截断 ⇒ 502。
 *     规则实现见 src/lib/llm-pool-select.ts (纯函数, 有性质测试兜着)。
 *   - provider.isActive=false 的跳过; 某 provider 没有默认模型 ⇒ 退化取它全部
 *     active 模型并告警 (不让整个供给源掉线)
 *   - 默认跳过 isDead=true; includeDead=true 时一并返回 (给探活兜底用)
 *   - 跳过配额用尽的 key
 *   - 同一 provider 内 keyCipher 相同的重复登记只留一条
 *   - decrypt 失败的跳过 (不入候选)
 *   - 排序: tier asc (主力层在前) → priority asc (同层内 primary 在前)
 */
export async function getAllActiveLLMKeysAcrossModels(): Promise<ActiveKey[]> {
  return getLLMKeysAcrossModels(false);
}

/** 同上, 但含 isDead=true 的 key (llm-pool 探活兜底用) */
export async function getAllLLMKeysAcrossModels(): Promise<ActiveKey[]> {
  return getLLMKeysAcrossModels(true);
}

async function getLLMKeysAcrossModels(includeDead: boolean): Promise<ActiveKey[]> {
  const models = await prisma.lLMModel.findMany({
    where: { isActive: true, provider: { isActive: true } },
    select: { id: true, name: true, providerId: true, isDefault: true },
    orderBy: { name: "asc" },
  });
  if (!models.length) return [];

  // 2026-12-10: 每个 provider 只取默认模型 (详见 llm-pool-select.ts 的说明)
  const selection = selectPoolModelIds(models);
  for (const w of selection.warnings) console.warn(`[llm-key-manager] ${w}`);
  if (!selection.modelIds.size) return [];

  const candidates = await prisma.lLMKey.findMany({
    where: {
      modelId: { in: [...selection.modelIds] },
      isActive: true,
      ...(includeDead ? {} : { isDead: false }),
    },
    orderBy: { priority: "asc" },
    include: {
      model: {
        select: {
          name: true, displayName: true,
          provider: { select: { name: true, displayName: true, apiFormat: true, baseURL: true } },
        },
      },
    },
  });

  // 2026-12-10: 同一 provider 内 keyCipher 相同 ⇒ 同一把 key 的重复登记, 只留一条。
  //   (生产 DB 里 minimax 的 M3 行和 M3.1-Flash 行挂的就是同一把 key;
  //    重复进池 ⇒ failover 会把同一把 key 当两把切, 白耗重试次数。)
  //   判定逻辑放在 src/lib/llm-pool-select.ts (纯函数, 有性质测试 P14 兜着)。
  const rowById = new Map<string, (typeof candidates)[number]>(
    candidates.map((k) => [k.id, k] as const),
  );
  const dedupe = dedupeKeysByCipher(
    candidates.map((k) => ({
      id: k.id,
      providerId: k.model.provider.name,
      modelId: k.modelId,
      keyCipher: k.keyCipher,
      priority: k.priority,
    })),
  );
  for (const d of dedupe.dropped) {
    console.warn(
      `[llm-key-manager] key ${d.id.slice(0, 6)} 与池内另一条记录是同一把 key ` +
        `(provider=${d.providerId}, model=${rowById.get(d.id)?.model.name}), 跳过重复登记`,
    );
  }

  const out: ActiveKey[] = [];
  for (const kept of dedupe.kept) {
    const k = rowById.get(kept.id);
    if (!k) continue;
    // 配额检查 (null = 未知, 跳过检查)
    if (!includeDead && k.quotaMonthlyTokens && k.quotaMonthlyTokens > 0) {
      if (k.usedTokens >= k.quotaMonthlyTokens) continue;
    }
    try {
      const plaintext = decryptKey(k.keyCipher);
      out.push({
        id: k.id,
        modelId: k.modelId,
        modelName: k.model.name,
        providerName: k.model.provider.name,
        apiFormat: k.model.provider.apiFormat,
        baseURL: k.model.provider.baseURL,
        plaintext,
        keyHint: k.keyHint,
        priority: k.priority,
        isDead: k.isDead,
        tier: tierForProvider(k.model.provider.name),
      });
    } catch {
      // decrypt 失败 ⇒ 这把 key 真的不可用, 不进候选
    }
  }

  // tier asc (主力层在前) → priority asc
  out.sort((a, b) => (a.tier ?? 1) - (b.tier ?? 1) || a.priority - b.priority);
  return out;
}

// ============== 用量追踪 + 配额告警 ==============

export interface TrackUsageInput {
  keyId: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  latencyMs?: number;
  status?: "ok" | "error";
  errorMsg?: string;
  modelName?: string;
  providerName?: string;
  caller?: string;
  candidateId?: string;
  projectId?: string;
  userId?: string;
}

/** 80% / 95% 告警阈值 (env 覆盖,默认 80 / 95) */
const ALERT_THRESHOLD_80 = Number(process.env.LLM_ALERT_THRESHOLD_80 || 80);
const ALERT_THRESHOLD_95 = Number(process.env.LLM_ALERT_THRESHOLD_95 || 95);

export async function trackUsage(input: TrackUsageInput): Promise<{
  alertSent: "none" | "warning" | "critical";
  usedTokens: number;
  quota: number | null;
  percent: number;
}> {
  const prompt = input.promptTokens || 0;
  const completion = input.completionTokens || 0;
  const total = input.totalTokens || prompt + completion;
  const status = input.status || "ok";

  // 1. 写 LLMUsage
  await prisma.lLMUsage.create({
    data: {
      keyId: input.keyId,
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: total,
      latencyMs: input.latencyMs || null,
      status,
      errorMsg: input.errorMsg || null,
      modelName: input.modelName || null,
      providerName: input.providerName || null,
      caller: input.caller || null,
      candidateId: input.candidateId || null,
      projectId: input.projectId || null,
      userId: input.userId || null,
    },
  });

  // 2. 更新 LLMKey 的 usedTokens / lastUsedAt / 错误状态
  const key = await prisma.lLMKey.findUnique({ where: { id: input.keyId } });
  if (!key) {
    return { alertSent: "none", usedTokens: 0, quota: null, percent: 0 };
  }

  // 月度重置 (新月份)
  const curMonth = new Date().getMonth() + 1;
  const needReset = key.lastResetMonth !== curMonth;
  const newUsed = needReset ? (status === "ok" ? total : 0) : key.usedTokens + (status === "ok" ? total : 0);

  await prisma.lLMKey.update({
    where: { id: input.keyId },
    data: {
      usedTokens: newUsed,
      lastResetMonth: curMonth,
      lastUsedAt: status === "ok" ? new Date() : key.lastUsedAt,
      lastErrorAt: status === "error" ? new Date() : key.lastErrorAt,
      lastErrorMsg: status === "error" ? (input.errorMsg?.slice(0, 500) || null) : key.lastErrorMsg,
      alertSent80: needReset ? false : key.alertSent80,
      alertSent95: needReset ? false : key.alertSent95,
    },
  });

  // 3. 配额告警 (只对 ok 状态)
  if (status === "ok" && key.quotaMonthlyTokens && key.quotaMonthlyTokens > 0) {
    const percent = (newUsed / key.quotaMonthlyTokens) * 100;
    if (percent >= ALERT_THRESHOLD_95 && !key.alertSent95) {
      await sendQuotaAlert({
        keyHint: key.keyHint,
        role: key.role,
        note: key.note,
        usedTokens: newUsed,
        quota: key.quotaMonthlyTokens,
        percent,
        level: "critical",
      });
      await prisma.lLMKey.update({ where: { id: input.keyId }, data: { alertSent95: true, alertSent80: true } });
      return { alertSent: "critical", usedTokens: newUsed, quota: key.quotaMonthlyTokens, percent };
    }
    if (percent >= ALERT_THRESHOLD_80 && !key.alertSent80) {
      await sendQuotaAlert({
        keyHint: key.keyHint,
        role: key.role,
        note: key.note,
        usedTokens: newUsed,
        quota: key.quotaMonthlyTokens,
        percent,
        level: "warning",
      });
      await prisma.lLMKey.update({ where: { id: input.keyId }, data: { alertSent80: true } });
      return { alertSent: "warning", usedTokens: newUsed, quota: key.quotaMonthlyTokens, percent };
    }
    return { alertSent: "none", usedTokens: newUsed, quota: key.quotaMonthlyTokens, percent };
  }
  return { alertSent: "none", usedTokens: newUsed, quota: key.quotaMonthlyTokens, percent: 0 };
}

async function sendQuotaAlert(p: {
  keyHint: string;
  role: string;
  note: string | null;
  usedTokens: number;
  quota: number;
  percent: number;
  level: "warning" | "critical";
}) {
  const card = {
    config: { wide_screen_mode: true },
    header: {
      template: p.level === "critical" ? "red" : "orange",
      title: { tag: "plain_text", content: `⚠️ LLM 用量 ${p.level === "critical" ? "已超 95%" : "已达 80%"}` },
    },
    elements: [
      { tag: "div", text: { tag: "lark_md", content: `**Key** · \`${p.keyHint}\` (${p.role})${p.note ? ` · ${p.note}` : ""}` } },
      { tag: "hr" },
      { tag: "div", text: { tag: "lark_md", content: `**用量** · ${p.usedTokens.toLocaleString()} / ${p.quota.toLocaleString()} tokens\n**占比** · **${p.percent.toFixed(1)}%**\n**阈值** · ${p.level === "critical" ? "≥ 95% (红色 · 紧急)" : "≥ 80% (橙色 · 预警)"}` } },
      { tag: "hr" },
      { tag: "div", text: { tag: "lark_md", content: "**建议** · 及时增配配额 / 加新 key,避免服务中断" } },
      { tag: "hr" },
      { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · LLM Key 用量告警" }] },
    ],
  };
  // 不阻塞调用方
  sendNotifyCard(card).catch((e) => console.error("[trackUsage] feishu notify failed:", e));
}

// ============== 用量快照 ==============

export interface UsageSnapshotRow {
  keyId: string;
  keyHint: string;
  role: string;
  modelId: string;
  modelName: string;
  providerName: string;
  usedTokens: number;
  quota: number | null;
  percent: number;          // 0-100+
  alertLevel: "normal" | "warning" | "critical";
  isActive: boolean;
  isDead: boolean;
  lastUsedAt: Date | null;
  lastErrorAt: Date | null;
  lastErrorMsg: string | null;
  note: string | null;
}

export async function getUsageSnapshot(opts: { modelId?: string; providerId?: string } = {}): Promise<UsageSnapshotRow[]> {
  const where: any = {};
  if (opts.modelId) where.modelId = opts.modelId;
  if (opts.providerId) where.model = { providerId: opts.providerId };

  const keys = await prisma.lLMKey.findMany({
    where,
    orderBy: { priority: "asc" },
    select: {
      id: true, keyHint: true, role: true, priority: true,
      usedTokens: true, quotaMonthlyTokens: true,
      isActive: true, isDead: true,
      lastUsedAt: true, lastErrorAt: true, lastErrorMsg: true, note: true,
      model: {
        select: {
          id: true, name: true,
          provider: { select: { id: true, name: true, displayName: true } },
        },
      },
    },
  });

  return keys.map((k) => {
    const quota = k.quotaMonthlyTokens || null;
    const percent = quota && quota > 0 ? (k.usedTokens / quota) * 100 : 0;
    let alertLevel: "normal" | "warning" | "critical" = "normal";
    if (quota && quota > 0) {
      if (percent >= ALERT_THRESHOLD_95) alertLevel = "critical";
      else if (percent >= ALERT_THRESHOLD_80) alertLevel = "warning";
    }
    return {
      keyId: k.id,
      keyHint: k.keyHint,
      role: k.role,
      modelId: k.model.id,
      modelName: k.model.name,
      providerName: k.model.provider.name,
      usedTokens: k.usedTokens,
      quota,
      percent,
      alertLevel,
      isActive: k.isActive,
      isDead: k.isDead,
      lastUsedAt: k.lastUsedAt,
      lastErrorAt: k.lastErrorAt,
      lastErrorMsg: k.lastErrorMsg,
      note: k.note,
    };
  });
}

// ============== 用量聚合 (按 model / provider / 时间范围) ==============

export interface UsageAggregate {
  totalCalls: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalErrors: number;
  errorRate: number;       // 0-1
  avgLatencyMs: number | null;
}

export async function getUsageAggregate(opts: {
  keyId?: string;
  modelName?: string;
  providerName?: string;
  caller?: string;
  startDate?: Date;
  endDate?: Date;
} = {}): Promise<UsageAggregate> {
  const where: any = {};
  if (opts.keyId) where.keyId = opts.keyId;
  if (opts.modelName) where.modelName = opts.modelName;
  if (opts.providerName) where.providerName = opts.providerName;
  if (opts.caller) where.caller = opts.caller;
  if (opts.startDate || opts.endDate) {
    where.createdAt = {};
    if (opts.startDate) where.createdAt.gte = opts.startDate;
    if (opts.endDate) where.createdAt.lte = opts.endDate;
  }

  const usages = await prisma.lLMUsage.findMany({
    where,
    select: { promptTokens: true, completionTokens: true, totalTokens: true, latencyMs: true, status: true },
  });

  let prompt = 0, completion = 0, total = 0, errors = 0, latSum = 0, latCount = 0;
  for (const u of usages) {
    prompt += u.promptTokens;
    completion += u.completionTokens;
    total += u.totalTokens;
    if (u.status === "error") errors++;
    if (u.latencyMs != null) { latSum += u.latencyMs; latCount++; }
  }

  return {
    totalCalls: usages.length,
    totalPromptTokens: prompt,
    totalCompletionTokens: completion,
    totalTokens: total,
    totalErrors: errors,
    errorRate: usages.length > 0 ? errors / usages.length : 0,
    avgLatencyMs: latCount > 0 ? Math.round(latSum / latCount) : null,
  };
}
