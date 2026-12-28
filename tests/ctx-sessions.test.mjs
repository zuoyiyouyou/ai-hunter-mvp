// M5 P1: SessionEvent 独立表单测 (2026-08-31 拍板 4 点: 表名/64KB截断/不清理/db优先)
// 跑法: node --test tests/ctx-sessions.test.mjs
//   - _jiti-helper 自动加载 .env.local (DATABASE_URL=file:./prisma/dev.db → prisma/prisma/dev.db, D-87)
//   - 测试数据 traceId 一律 p1-se-test- 前缀, 结尾精确清理, 不碰真实数据
//   - deleteBefore 用例: 只对 createdAt 被改成历史时间的自有行断言真删, 不会误清其他数据
import { strict as assert } from "node:assert";
import { loadTsModule } from "./_jiti-helper.mjs";

const PREFIX = `p1-se-test-${process.pid}`;

const sessions = await loadTsModule("src/lib/ctx/sessions.ts");
const { prisma } = await loadTsModule("src/lib/prisma.ts");

const T1 = `${PREFIX}-small`;
const T2 = `${PREFIX}-big`;
const T3 = `${PREFIX}-old`;

async function cleanup() {
  await prisma.sessionEvent.deleteMany({ where: { traceId: { startsWith: PREFIX } } });
}

// ---- 1. append: db 落行 + buffer 有条 + payloadTruncated=false ----
await sessions.makeSessions().append({
  traceId: T1,
  type: "agent_started",
  agentName: "ctx-sessions-test",
  payload: { a: 1 },
});
const row1 = await prisma.sessionEvent.findFirst({ where: { traceId: T1 } });
assert.ok(row1, "db 应有 T1 行");
assert.equal(row1.payloadTruncated, false, "小 payload 不截断");
assert.equal(row1.type, "agent_started");
assert.equal(row1.agentName, "ctx-sessions-test");
assert.ok(
  sessions._debugGetSessionBuffer().some((e) => e.traceId === T1),
  "buffer 应有条"
);

// ---- 2. query: 读回形状 (ts number + payload 对象 + 新可选列) ----
await sessions.makeSessions().append({
  traceId: T1,
  type: "agent_completed",
  agentName: "ctx-sessions-test",
  payload: { ok: true },
  durationMs: 42,
  status: "ok",
});
const q1 = await sessions.makeSessions().query(T1);
assert.equal(q1.length, 2, "T1 应有 2 条");
assert.equal(typeof q1[0].ts, "number", "ts 应为 Unix ms");
assert.deepEqual(q1[0].payload, { a: 1 });
const done1 = q1.find((e) => e.type === "agent_completed");
assert.equal(done1.durationMs, 42, "durationMs 列应读回");
assert.equal(done1.status, "ok", "status 列应读回");

// ---- 3. 64KB 截断: payloadTruncated=true + {truncated, originalSize, preview} ----
await sessions.makeSessions().append({
  traceId: T2,
  type: "tool_called",
  agentName: "ctx-sessions-test",
  payload: { big: "x".repeat(70 * 1024) },
});
const row2 = await prisma.sessionEvent.findFirst({ where: { traceId: T2 } });
assert.equal(row2.payloadTruncated, true, "70KB payload 应标记截断");
const parsed2 = JSON.parse(row2.payload);
assert.equal(parsed2.truncated, true);
assert.ok(parsed2.originalSize > 64 * 1024, "originalSize 应记录原始大小");
assert.equal(Buffer.byteLength(parsed2.preview, "utf8"), 4096, "preview 应为 4KB 头部");
const q2 = await sessions.makeSessions().query(T2);
assert.equal(q2[0].payload.truncated, true, "query 读回也应带截断标记");

// ---- 4. count: db 优先口径 ----
assert.equal(await sessions.makeSessions().count(T1), 2);
assert.equal(await sessions.makeSessions().count(T2), 1);
assert.equal(await sessions.makeSessions().count(`${PREFIX}-none`), 0);

// ---- 5. deleteBefore: 只删早于 cutoff 的自有行 (先造一行历史时间戳) ----
await sessions.makeSessions().append({
  traceId: T3,
  type: "agent_failed",
  agentName: "ctx-sessions-test",
  payload: { err: "old" },
  status: "error",
  errorMsg: "x".repeat(800),  // 入库应截断到 500 字
});
const row3 = await prisma.sessionEvent.findFirst({ where: { traceId: T3 } });
assert.equal(row3.errorMsg.length, 500, "errorMsg 应截断 500 字");
await prisma.sessionEvent.update({
  where: { id: row3.id },
  data: { createdAt: new Date("2020-01-01T00:00:00Z") },
});
const deleted = await sessions.makeSessions().deleteBefore(new Date("2021-01-01T00:00:00Z"));
assert.equal(deleted, 1, "只应删 1 条历史行");
assert.equal(await sessions.makeSessions().count(T3), 0, "T3 应被清理");
assert.equal(await sessions.makeSessions().count(T1), 2, "T1 不受影响");

// ---- 收尾: 精确清理本测试全部数据 ----
await cleanup();
const left = await prisma.sessionEvent.count({ where: { traceId: { startsWith: PREFIX } } });
assert.equal(left, 0, "清理后应无残留");

console.log("ctx-sessions 5/5 pass");
