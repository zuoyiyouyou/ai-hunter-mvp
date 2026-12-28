// AI Hunter · LLM key 健康巡检 (2026-12-09)
//
// POST /api/cron/llm-key-health
// 鉴权: X-Cron-Secret header (跟其他 cron 端点一致)
//
// 背景 (2026-12-08 P0 事故的直接教训):
//   生产 LLM 曾全面瘫痪 (502 "no active keys"), 但**没有任何告警** ——
//   LLM 失败只在 API 响应里体现, 没人主动去调那个接口就发现不了。
//   根因是 LLMKey.isDead (历史状态) 与真实可用性相反, 而池只读 isDead=false。
//
// 本端点做什么 (每次巡检):
//   1. 逐把实测 LLMKey (真实发一个最小请求)
//   2. 跟库里的 isDead 对比 ⇒ 找出「标记与实际不符」的 key
//   3. 统计「可用 key 数」⇒ 少于阈值就是高危
//   4. 有异常 ⇒ 自动校正标记 + 推飞书卡片给维护者
//   5. 无异常 ⇒ 静默返回 (不打扰)
//
// 设计取舍:
//   - 只在有异常时才推飞书 ⇒ 不会变成噪音源
//   - 异常时**同时自动校正标记** ⇒ 不只报, 还能自愈 (与 llm-pool 的兜底探测互补:
//     那个是"用之前发现", 这个是"定时发现")
//   - 阈值可用环境变量调: LLM_KEY_HEALTH_MIN_ALIVE (默认 1)
//
// 成本说明 (2026-12-09 调整):
//   每次巡检会对每把 active key 发一个真实请求 (max_tokens=5)。
//   原计划 30min 一次 = 每天 192 次请求, 对已两次 429 的 Token Plan 额度池是真实负担。
//   现改为 60min 一次 = 每天 96 次; 且**只在标记可疑时才全量探测**:
//     - 库里全部标记为「活」 ⇒ 只探测默认模型的 priority 最小的 1 把 (快路径)
//       确认健康就不打其余的 ⇒ 常规巡检 = 1 次请求/小时
//     - 有任何一把被标「死」或探测失败 ⇒ 全量探测 (慢路径, 但那时才需要全面体检)
//
// 返回: { ok, alive, total, mismatched, corrected, notified }

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withCronAuth } from "@/lib/with-auth";
import { decryptKey } from "@/lib/llm-key-manager";
import { sendNotifyCard } from "@/lib/feishu-notify";
import { tierForProvider } from "@/lib/llm-tier";
// 2026-12-10: 校正 DB 标记后刷新内存里的 clientPool (见下方 4.5 步)
import { refreshLLMClients } from "@/lib/llm-pool";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 可用 key 数低于此值就算高危 */
const MIN_ALIVE = Number(process.env.LLM_KEY_HEALTH_MIN_ALIVE || 1);

/** 告警去重: 同一异常 24 小时内只推一次 (防噪音) */
const NOTIFY_INTERVAL_MS = Number(process.env.LLM_KEY_HEALTH_NOTIFY_INTERVAL_MS || 24 * 60 * 60 * 1000);

/** 去重状态文件 (记录上次推送的异常指纹) */
const STATE_FILE = process.env.LLM_KEY_HEALTH_STATE_FILE || "/tmp/llm-key-health-notify.json";

interface KeyProbeResult {
  id: string;
  keyHint: string;
  modelName: string;
  isDeadInDb: boolean;
  actuallyUsable: boolean;
  detail: string;
}

/**
 * 实测一把 key 能不能真调通。
 * 用最小请求 (max_tokens=5) —— 便宜、快, 且足以触发鉴权/额度错误。
 */
async function probeKey(
  plaintext: string,
  modelName: string,
  baseURLIn: string | null | undefined,
): Promise<{ ok: boolean; detail: string }> {
  // 2026-12-10: **必须用这把 key 自己所属 provider 的 baseURL**。
  //   原来硬编码 MiniMax 地址 —— 接入 magpie 后, magpie 的 key 会被发到
  //   api.minimax.chat 去测 ⇒ 必然失败 ⇒ 被误判为不可用 ⇒ 「自动校正」把
  //   它的 isDead 写成 true ⇒ **灾备还没用上就被自己打死了**。
  const baseURL = (baseURLIn || process.env.MINIMAX_BASE_URL || "https://api.minimax.chat/v1").replace(/\/+$/, "");
  try {
    const r = await fetch(`${baseURL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${plaintext}` },
      body: JSON.stringify({
        model: modelName,
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 5,
      }),
    });
    const text = await r.text();
    if (r.status === 200) {
      let tokens = "?";
      try {
        tokens = JSON.parse(text).usage?.total_tokens ?? "?";
      } catch {
        /* ignore */
      }
      return { ok: true, detail: `OK tokens=${tokens}` };
    }
    let code = "-";
    let msg = text.slice(0, 140);
    try {
      const j = JSON.parse(text);
      code = j.error?.code ?? "-";
      msg = String(j.error?.message ?? msg).slice(0, 140);
    } catch {
      /* ignore */
    }
    return { ok: false, detail: `http=${r.status} code=${code} ${msg}` };
  } catch (e: any) {
    return { ok: false, detail: `ERR ${String(e?.message || e).slice(0, 120)}` };
  }
}

export const POST = withCronAuth(async (req: NextRequest) => {
  const startedAt = Date.now();
  const results: KeyProbeResult[] = [];
  const corrected: string[] = [];

  try {
    // 1. 取所有 active 的 key (含 isDead 的 —— 那正是要查的对象)
    const keys = await prisma.lLMKey.findMany({
      where: { isActive: true },
      include: {
        model: {
          select: {
            name: true, isActive: true, isDefault: true,
            // 2026-12-10: 带上 provider 的 baseURL —— 实测必须打回它自己的网关
            provider: { select: { name: true, baseURL: true, isActive: true } },
          },
        },
      },
      orderBy: [{ model: { isDefault: "desc" } }, { priority: "asc" }],
    });

    if (!keys.length) {
      return NextResponse.json(
        { ok: false, error: "no_keys", message: "库里没有任何 active 的 LLMKey" },
        { status: 500 },
      );
    }

    // 2. 逐把实测
    //
    //    快路径 (省额度): 库里所有 key 都标「活」时, 只先探测默认模型 priority 最小的
    //    那一把 —— 它就是池里实际在用的主力。若它健康, 就没有必要打其余的
    //    (省下 3 次请求/次巡检, 对已两次 429 的额度池是实在的节省)。
    //    若它不健康, 或库里本来就有标「死」的 key ⇒ 走慢路径全量探测。
    const allMarkedAlive = keys.every((k) => !k.isDead);
    const fastPath = allMarkedAlive;

    // 快路径下每层只探一把 (priority 最小的 = 池里实际在用的那把)。
    //
    // 2026-12-10: 改成**按 tier 分层各探一把** (主力层 1 把 + 灾备层 1 把)。
    //   原来只看「默认模型的第一把」—— 接入 magpie 灾备后, 灾备层的 key
    //   永远不会被验证, 等到真需要它的时候可能早就坏了。
    //   每层一把 = 每次巡检 2 次请求 (max_tokens=5), 成本可忽略。
    let probeList = keys;
    if (fastPath) {
      const byTier = new Map<number, typeof keys>();
      for (const k of keys) {
        const tier = tierForProvider(k.model.provider.name);
        if (!byTier.has(tier)) byTier.set(tier, []);
        byTier.get(tier)!.push(k);
      }
      probeList = [...byTier.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, list]) => list.slice(0, 1))
        .flat();
    }

    for (const k of probeList) {
      let plaintext: string;
      try {
        plaintext = decryptKey(k.keyCipher);
      } catch (e: any) {
        results.push({
          id: k.id,
          keyHint: k.keyHint,
          modelName: k.model.name,
          isDeadInDb: k.isDead,
          actuallyUsable: false,
          detail: `decrypt 失败: ${String(e?.message || e).slice(0, 90)}`,
        });
        continue;
      }
      const r = await probeKey(plaintext, k.model.name, k.model.provider.baseURL);
      results.push({
        id: k.id,
        keyHint: k.keyHint,
        modelName: k.model.name,
        isDeadInDb: k.isDead,
        actuallyUsable: r.ok,
        detail: r.detail,
      });
    }

    // 2b. 快路径下若那把主力探测失败 ⇒ 立刻升级为全量探测
    //   (只有这时才值得把其余 key 都打一遍 —— 那说明池里真出问题了)
    let usedFastPath = fastPath;
    if (fastPath && results.some((r) => !r.actuallyUsable)) {
      console.warn("[llm-key-health] 快路径探测发现异常, 升级为全量探测");
      usedFastPath = false;
      results.length = 0;
      for (const k of keys) {
        let plaintext: string;
        try {
          plaintext = decryptKey(k.keyCipher);
        } catch (e: any) {
          results.push({
            id: k.id,
            keyHint: k.keyHint,
            modelName: k.model.name,
            isDeadInDb: k.isDead,
            actuallyUsable: false,
            detail: `decrypt 失败: ${String(e?.message || e).slice(0, 90)}`,
          });
          continue;
        }
        const r = await probeKey(plaintext, k.model.name, k.model.provider.baseURL);
        results.push({
          id: k.id,
          keyHint: k.keyHint,
          modelName: k.model.name,
          isDeadInDb: k.isDead,
          actuallyUsable: r.ok,
          detail: r.detail,
        });
      }
    }

    // 3. 统计可用 key
    //
    // 2026-12-10: 口径从「默认模型」改成**主力层 (tier 0)**。
    //   原来按 model.isDefault 过滤, 而 isDefault 是「每个 provider 内」的默认 ——
    //   接入 magpie 后, magpie provider 里也会有一个 isDefault 的模型,
    //   原来那个 `find((k) => k.model.isDefault)` 会**随机取到其中一把**,
    //   统计口径就漂了。现在按 tier 取主力层, 口径明确且稳定。
    const tierOf = (modelName: string, providerName: string) => tierForProvider(providerName);
    const tierByKeyId = new Map<string, number>();
    for (const k of keys) tierByKeyId.set(k.id, tierOf(k.model.name, k.model.provider.name));
    const primaryTier = Math.min(...[...tierByKeyId.values()]);
    const primaryKeys = keys.filter((k) => tierByKeyId.get(k.id) === primaryTier);
    const primaryModelNames = new Set(primaryKeys.map((k) => k.model.name));
    const defaultKeyCount = primaryKeys.length;
    const defaultKeys = results.filter((r) => primaryModelNames.has(r.modelName));
    // 主力层的主模型名 (告警文案 + 返回值用)
    const defaultModel = primaryKeys[0]?.model.name || keys[0]?.model.name || "unknown";

    // 灾备层统计 (2026-12-10): 灾备不可用时维护者要能一眼看到,
    //   否则"有灾备"只是配置上的说法, 坏了也没人知道。
    const standbyKeys = keys.filter((k) => (tierByKeyId.get(k.id) ?? 0) > primaryTier);
    const standbyModelNames = new Set(standbyKeys.map((k) => k.model.name));
    const standbyResults = results.filter((r) => standbyModelNames.has(r.modelName));
    const standbyAlive = standbyResults.filter((r) => r.actuallyUsable).length;
    const standbyTotal = standbyKeys.length;
    // 2026-12-10: 灾备层**全挂**也要告警。
    //   之前只在主力层不足时告警 ⇒ 灾备层 (magpie) 整条链路挂了 (隧道断 / macmini 重启 /
    //   magpie 额度耗尽) 也**一声不响** —— 而那正是"有灾备"这句话最需要被验证的时刻。
    //   实测风险面: magpie 走 lh 的 127.0.0.1:3426 反向隧道, 对端是 macmini;
    //   macmini 有 FileVault 且无自动登录, 重启后用户级 launchd 任务不启动 ⇒ 隧道不通。
    const lowStandby = standbyTotal > 0 && standbyAlive === 0;
    const probedAlive = defaultKeys.filter((r) => r.actuallyUsable).length;
    const probedTotal = defaultKeys.length;
    // 快路径只探了 1 把 ⇒ 其余的可用性未知, 但**库里标记为活** ⇒ 按「至少可用」计
    //   ⇒ alive 表示"已确认可用的把数下限", 不会因少探而误报不足。
    //   慢路径全量探测 ⇒ alive 就是确切值。
    const alive = usedFastPath ? probedAlive + (defaultKeyCount - probedTotal) : probedAlive;
    const total = defaultKeyCount;

    // 4. 找出「标记与实测不符」的, 并自动校正
    //    ⚠️ 判定方向 (2026-12-09 修正): 「不符」= 标记说的与实测说的不一致。
    //       库里 isDead=false 表示「标记为活」, 所以「标记为活」⇔ !isDeadInDb。
    //       不符 ⇔ actuallyUsable !== !isDeadInDb
    //         - 标记为活( isDead=false) 但实测不可用 ⇒ 不符 (会被漏在池外 ⇒ 少一把可用)
    //         - 标记为死( isDead=true ) 但实测可用   ⇒ 不符 (会被误踢出池 ⇒ 少一把可用)
    //       之前误写成 === , 结果正好相反: 一致状态被报成不符、真正的不符被漏掉。
    //       (生产实测佐证: corrected 全是 "isDead 0→0" 空操作, 而真正不符的 kRPE 没被抓到)
    const mismatched = results.filter((r) => r.actuallyUsable !== !r.isDeadInDb);
    // 记录哪些 key 曾经不符 (校正后 isDeadInDb 会被更新, 用这个集合来判断文案)
    const mismatchedHints = new Set(mismatched.map((r) => r.id));
    let correctedCount = 0;
    for (const m of mismatched) {
      const shouldBeDead = !m.actuallyUsable;
      try {
        await prisma.lLMKey.update({
          where: { id: m.id },
          data: {
            isDead: shouldBeDead,
            deadReason: shouldBeDead ? `巡检实测不可用: ${m.detail}` : null,
            lastErrorAt: shouldBeDead ? Date.now() : null,
            lastErrorMsg: shouldBeDead ? m.detail : null,
          },
        });
        corrected.push(`${m.keyHint} isDead ${m.isDeadInDb ? 1 : 0}→${shouldBeDead ? 1 : 0}`);
        correctedCount++;
        // 同步更新快照 —— 否则告警文案里的「库里标记」还是旧值, 会误导看告警的人
        m.isDeadInDb = shouldBeDead;
      } catch (e: any) {
        // 校正失败不致命 —— 至少告警里会看到
      }
    }

    // 4.5 校正后刷新内存里的 clientPool (2026-12-10)
    //
    // 为什么必须刷: 巡检改的是 **DB 里的 isDead**, 而进程内的 clientPool 是在
    //   启动/上次 refresh 时按当时的 DB 状态建的。网络类错误按设计**不标 dead**
    //   (只算软错误, 不杀 key), 于是「主力层网关挂了」这种真实故障里,
    //   坏 key 会永远留在内存池中 ⇒ **每个请求都要先撞一次坏 key** 才轮到灾备层,
    //   白白多一轮网络失败 (实测每次 5~20 ms)。
    //   刷完池之后, 被判定不可用的 key 直接从池里消失 ⇒ 请求直奔灾备层。
    //
    // 只在**真的改了标记**时才刷 (避免每次巡检都重建池)。刷新是原子替换,
    //   不会让在途请求看到空池 (见 llm-pool.ts 的 refreshLLMClients)。
    let poolRefreshed: { count: number; source: string } | null = null;
    if (correctedCount > 0) {
      try {
        const r = await refreshLLMClients();
        poolRefreshed = { count: r.count, source: r.source };
        console.log(
          `[llm-key-health] 已校正 ${correctedCount} 把 key 的标记, 并刷新内存池 (${r.count} key(s), source=${r.source})`,
        );
      } catch (e: any) {
        console.warn(`[llm-key-health] 刷新内存池失败 (不影响本次校正): ${e?.message?.slice(0, 120)}`);
      }
    }

    // 5. 有异常才推飞书 (不制造噪音)
    const lowAlive = alive < MIN_ALIVE;
    let notified = false;
    if (lowAlive || lowStandby || mismatched.length > 0) {
      // 去重: 同一异常持续存在时, 24 小时内只推一次
      //   否则异常没被修好时, 每次巡检都推一遍 = 变成噪音源, 反而让人忽略
      const fingerprint = `${defaultModel}|${alive}/${total}|${[...mismatchedHints].sort().join(",")}|sb:${standbyAlive}/${standbyTotal}`;
      let suppressed = false;
      try {
        const fs = await import("node:fs");
        if (fs.existsSync(STATE_FILE)) {
          const prev = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
          if (prev.fingerprint === fingerprint && Date.now() - (prev.at || 0) < NOTIFY_INTERVAL_MS) {
            suppressed = true;
          }
        }
      } catch {
        /* 读状态失败 ⇒ 不抑制 (宁可多推一次) */
      }
      if (suppressed) {
        console.warn(
          `[llm-key-health] 24h 内已推过同样的异常 (${fingerprint}), 本次抑制`
        );
      } else {
        const lines = results
          .map(
            (r) =>
              `· ${r.keyHint} / ${r.modelName}: ${r.actuallyUsable ? "可用" : "不可用"} (${r.detail})${
                mismatchedHints.has(r.id) ? " ← 标记与实际不符(已校正)" : ""
              }`,
          )
          .join("\n");
        const card = {
          header: {
            template: "red",
            title: { tag: "plain_text", content: "LLM Key 健康巡检告警" },
          },
          elements: [
            {
              tag: "div",
              text: {
                tag: "lark_md",
                content:
                  `**默认模型**: ${defaultModel}\n` +
                  `**可用 key**: ${alive} / ${total} (阈值 ${MIN_ALIVE})\n` +
                  (lowAlive ? "**状态**: 可用 key 不足, LLM 调用可能全部失败\n" : "") +
                  // 灾备层状态 (2026-12-10): 有灾备就把它摆出来, 灾备全挂时明确说
                  (standbyTotal > 0
                    ? `**灾备层**: ${standbyAlive} / ${standbyTotal} 可用 (${[...standbyModelNames].join(", ")})\n`
                    : "**灾备层**: 未配置\n") +
                  (lowStandby
                    ? "**灾备层不可用**: 主力层一旦断供, 请求将直接失败 (检查 magpie 隧道 / 对端 macmini)\n"
                    : "") +
                  (mismatched.length ? `**标记与实测不符**: ${mismatched.length} 条 (已自动校正)\n` : ""),
              },
            },
            { tag: "hr" },
            { tag: "div", text: { tag: "lark_md", content: lines } },
            ...(corrected.length
              ? [
                  { tag: "hr" },
                  {
                    tag: "div",
                    text: { tag: "lark_md", content: `**已自动校正**: ${corrected.join("; ")}` },
                  },
                ]
              : []),
            { tag: "hr" },
            {
              tag: "note",
              elements: [
                {
                  tag: "plain_text",
                  content:
                    "AI Hunter · LLM Key 健康巡检 · 标记校正后已自动刷新进程内池 (无需手动调 refresh)",
                },
              ],
            },
          ],
        };
        try {
          const sendResult = await sendNotifyCard(card);
          // ⚠️ sendNotify 是 fire-and-forget: 失败时**不抛异常**, 只返 { ok:false, error }
          //   (见 src/lib/feishu-notify.ts)。只看"没抛错"会把失败误报成成功。
          //   所以必须检查返回值 —— 这才是"真的推送出去了"的判据。
          if (sendResult?.ok) {
            notified = true;
            // 记下本次异常指纹, 供下次巡检做 24h 去重
            try {
              const fs = await import("node:fs");
              fs.mkdirSync("/tmp", { recursive: true });
              fs.writeFileSync(STATE_FILE, JSON.stringify({ fingerprint, at: Date.now() }));
            } catch {
              /* 写状态失败不影响告警本身 */
            }
          } else {
            // 推送失败 ⇒ 不要记去重状态 (否则下次也不会重推)
            const err = String(sendResult?.error || "未知原因");
            console.warn(`[llm-key-health] 飞书推送失败 (未记录去重状态): ${err.slice(0, 150)}`);
          }
        } catch (e: any) {
          console.warn(`[llm-key-health] 飞书推送异常: ${String(e?.message || e).slice(0, 120)}`);
        }
      }
    }

    return NextResponse.json({
      ok: true,
      defaultModel,
      alive,
      total,
      // 灾备层状态 (2026-12-10): standbyAlive/standbyTotal = 灾备层可用/总数
      standbyAlive,
      standbyTotal,
      standbyModels: [...standbyModelNames],
      minAlive: MIN_ALIVE,
      lowAlive,
      // 2026-12-10: 灾备层全挂标记 (供外部监控判定)
      lowStandby,
      mismatched: mismatched.length,
      corrected,
      // 2026-12-10: 本次是否刷新了内存池 (校正了标记才会刷)
      poolRefreshed,
      notified,
      probeMode: usedFastPath ? "fast(仅探测主力 key)" : "full(全量探测)",
      probed: results.length,
      elapsedMs: Date.now() - startedAt,
      results: results.map((r) => ({
        keyHint: r.keyHint,
        model: r.modelName,
        dbIsDead: r.isDeadInDb,
        usable: r.actuallyUsable,
        detail: r.detail,
      })),
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "health_check_failed", message: String(e?.message || e).slice(0, 200) },
      { status: 500 },
    );
  }
});
