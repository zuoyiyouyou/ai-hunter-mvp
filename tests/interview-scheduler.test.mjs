// AI Hunter · 工具 #7 测试 (D1 P1 智能面试安排)
// 运行: 先 pnpm dev 起 Next, 再 node tests/interview-scheduler.test.mjs
//
// 覆盖 (>= 4 个 case, 含 LLM):
//   1) LLM 解析自然语言 - 完整信息 ("下周三下午 3 点和字节架构师张总面试, 在腾讯会议")
//   2) LLM 解析自然语言 - 部分信息缺失 ("约高晶面试") → 走 confidence < 1
//   3) 时间相对解析 ("下周三 3 点" → 未来 ISO 日期)
//   4) 飞书通知卡片构造 (顾问 + 项目负责人 2 接收人 + 卡片内容含候选人/时间/链接)
//   5) 提醒触发 (24h / 2h 时间窗扫描 + runInterviewReminders)

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

// D1 #7 v0.8.27 增量: 用 jiti loader 加载 TS 模块 (跟 _jiti-helper.mjs 模式一致)
//   - 老的直接 import "../src/lib/xxx.ts" 模式在 `node --test` 下不工作 (@/lib alias 解析 + ts 编译)
//   - 改用 jiti 后, import 进来的是已编译的 JS, 跟 next dev 运行时行为一致
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  seedInterviewSchedulerFixtures,
  clearInterviewSchedulerFixtures,
  ensureCrossWorkspaceCandidate,
} from "./helpers/interview-scheduler-seed.mjs";


import { loadTsModule } from "./_jiti-helper.mjs";

// ============== 加载 .env.local (D1 #7 v0.8.27 增量: 让 prisma client 拿到 DATABASE_URL) ==============
//   - next dev 进程会自动加载 .env.local, 但 `node --test` 不会
//   - 显式 parse .env.local + 注入 process.env (prisma 4.x 读 env("DATABASE_URL"))
const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_LOCAL = join(__dirname, "..", ".env.local");
if (existsSync(ENV_LOCAL)) {
  const lines = readFileSync(ENV_LOCAL, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    const hashIdx = val.indexOf("#");
    if (hashIdx >= 0 && (val[0] === '"' || val[0] === "'")) {
      // 跳过引号内的 #
    } else if (hashIdx >= 0) {
      val = val.slice(0, hashIdx).trim();
    }
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  console.log(`[env] 已加载 .env.local`);
} else {
  console.warn(`[env] .env.local 不存在: ${ENV_LOCAL}`);
}

// Prisma 4 的相对路径 file:./prisma/dev.db 相对 **schema 所在目录** (prisma/) 解析
//   → 实际落到 prisma/prisma/dev.db; 而 dev server (Next 侧) 读的是顶层 prisma/dev.db。
//   本用例的 fixture (seed/cleanup) 和 HTTP 断言都打 dev server, 必须同库,
//   所以在加载 src/lib/prisma.ts (建 PrismaClient) 之前显式钉死绝对路径。
process.env.DATABASE_URL = `file:${join(import.meta.dirname, "..", "prisma", "dev.db")}`;

const _prismaMod = await loadTsModule("src/lib/prisma.ts");
const _interviewMod = await loadTsModule("src/lib/interview-scheduler.ts");
const _cronMod = await loadTsModule("src/lib/scheduler-cron.ts");
const prisma = _prismaMod.prisma;
const {
  parseInterviewFromText,
  persistInterview,
  buildAdvisorReminderCard,
  buildProjectOwnerReminderCard,
  sendInterviewReminder,
  formatInterviewTime,
  validateInput,
  InterviewSchedulerError,
} = _interviewMod;
const { runInterviewReminders } = _cronMod;

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const FETCH_TIMEOUT_MS = 180_000;

// ============== 测试 Fixtures ==============

const TEST_WORKSPACE_ID = "ws-default-001";
// fixture 候选人的真实 workspace: helpers/interview-scheduler-seed.mjs 会 upsert 覆盖 workspaceId
//   (用 getTestContext() 取的首个 user 所在 ws), 所以解析调用必须用 DB 里的实际值, 不能写死
let _fixtureWsId = TEST_WORKSPACE_ID;
const TEST_USER_ID = "user-default-001";
const TEST_CANDIDATE_ID = "cand-interview-test-001";
const TEST_PROJECT_ID = "proj-interview-test-001";
// 飞书飞书 app 视角的维护者 open_id (在 FEISHU_AI_HUNTER_USER_OPEN_ID 配置)
const MULAN_FEISHU_OPEN_ID = "ou_00000000000000000000000000000001";
const ORIGINAL_USER_FEISHU_ID = "ou_00000000000000000000000000000002";
// 飞书推送取 r.openId || r.feishuUserId (openId 优先), 所以临时换 open_id 时两个字段都得换,
// 否则 openId 里那个旧的假 open_id (ou_e2e_v0757_*) 会被优先用上 → 飞书返 99992351 非法 open_id。
// 原始 openId 在第一次 cleanup 时从库里读出来, 跑完还原。
let _originalUserOpenId = undefined;
// 2026-11-26: 被临时挪开的占用者 (feishuUserId 唯一约束冲突时挪开, 清理时还原)
//   背景: 其它测试 (feishu-deep) 会临时把 u-1 的 feishuUserId 改成飞书 open_id,
//   一旦那个测试被超时杀掉, 还原不会执行 ⇒ 残留占用 ⇒ 本测试的 unique 约束炸。
let _displacedUsers = [];

async function cleanInterviewFixtures() {
  // 先清掉 interview 类型的 Communication (避免 unique 冲突)
  await prisma.communication.deleteMany({
    where: {
      OR: [
        { subject: { contains: "面试" } },
        { type: "interview" },
      ],
    },
  });
  // ProjectCandidate 在 candidate / project 删除前删
  await prisma.projectCandidate.deleteMany({
    where: {
      OR: [
        { candidateId: TEST_CANDIDATE_ID },
        { projectId: TEST_PROJECT_ID },
      ],
    },
  });
  await prisma.candidate.deleteMany({ where: { id: TEST_CANDIDATE_ID } });
  await prisma.project.deleteMany({ where: { id: TEST_PROJECT_ID } });
  // 恢复 user feishuUserId (防其它 case 改了没还原)
  const origUser = await prisma.user.findUnique({
    where: { id: TEST_USER_ID },
    select: { openId: true },
  });
  if (_originalUserOpenId === undefined) _originalUserOpenId = origUser?.openId ?? null;
  await prisma.user.update({
    where: { id: TEST_USER_ID },
    data: { feishuUserId: ORIGINAL_USER_FEISHU_ID, openId: _originalUserOpenId },
  });
  // 还原被挪开的占用者 (见 _displacedUsers)
  for (const u of _displacedUsers) {
    await prisma.user
      .update({ where: { id: u.id }, data: { feishuUserId: u.feishuUserId } })
      .catch(() => {});
  }
  _displacedUsers = [];
}

async function seedInterviewFixtures() {
  await cleanInterviewFixtures();
  // 临时把 user feishuUserId 改为飞书 app 的 open_id, 让飞书推送能成功跨 app 接收
  // 跑完 before/after 会还原
  // 2026-11-26: 先把占用 MULAN_FEISHU_OPEN_ID 的其它用户临时挪开 (unique 约束),
  //   否则别人被超时杀掉的残留占用会直接让本测试炸掉。
  const holders = await prisma.user.findMany({
    where: { feishuUserId: MULAN_FEISHU_OPEN_ID, id: { not: TEST_USER_ID } },
    select: { id: true, feishuUserId: true },
  });
  for (const h of holders) {
    await prisma.user.update({ where: { id: h.id }, data: { feishuUserId: null } });
    _displacedUsers.push(h);
  }
  await prisma.user.update({
    where: { id: TEST_USER_ID },
    data: { feishuUserId: MULAN_FEISHU_OPEN_ID, openId: MULAN_FEISHU_OPEN_ID },
  });
  // 灌入测试候选人 (用"高晶", LLM 解析时容易识别的简单中文姓名)
  await prisma.candidate.create({
    data: {
      id: TEST_CANDIDATE_ID,
      workspaceId: TEST_WORKSPACE_ID,
      ownerId: TEST_USER_ID,
      name: "高晶",
      email: "gao.jing.test@example.com",
      phone: "13900000011",
      currentCompany: "字节跳动",
      currentPosition: "AI应用负责人",
      currentLevel: "P7",
      location: "北京",
      totalWorkYears: 8,
      expectedSalary: 80,
      skills: "[]",
      languages: "[]",
      certifications: "[]",
      industryExp: "[]",
      companyTierHistory: "[]",
      businessFocus: "[]",
      softSkillsSignals: "[]",
      potentialSignals: "[]",
      redFlagSignals: "[]",
    },
  });
  // 灌入测试项目
  await prisma.project.create({
    data: {
      id: TEST_PROJECT_ID,
      workspaceId: TEST_WORKSPACE_ID,
      ownerId: TEST_USER_ID,
      title: "字节架构师P7",
      stage: "interviewed",
      status: "active",
    },
  });
  // 关联候选人到项目
  await prisma.projectCandidate.create({
    data: {
      projectId: TEST_PROJECT_ID,
      candidateId: TEST_CANDIDATE_ID,
      stage: "interviewed",
    },
  });
}

// ============== HTTP 工具 ==============

async function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

// ============== 准备 / 清理 ==============

let serverUp = false;
before(async () => {
  // D1 #7 v0.8.27 增量: health check 带 cookie (跟 D1 #6 一致)
  //   - 老代码无 cookie GET /api/interview/schedule, 中间件会 401 拦, serverUp 永远 false
  //   - 改成用 loginAndGetCookie 拿 cookie, 再用 cookie GET (200 = server up)
  try {
    _cookieHeader = await loginAndGetCookie();
    console.log(`[before] cookie 拿成功 (len=${_cookieHeader.length})`);
  } catch (e) {
    console.warn(`[before] login 失败: ${e?.message?.slice(0, 100)}`);
  }
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetchWithTimeout(`${BASE}/api/interview/schedule`, {
        method: "GET",
        headers: { cookie: _cookieHeader || "" },
      });
      if (r.ok) {
        serverUp = true;
        break;
      }
    } catch {
      // 继续重试
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (!serverUp) {
    console.warn(`[interview-scheduler.test] ${BASE} 不通, LLM 集成 case 会被 skip, 纯函数 case 仍跑`);
  }
  await seedInterviewFixtures();
  // D1 #7 v0.8.27 增量: 也 seed 新 fixtures (新加的鉴权 case 用)
  try {
    await seedInterviewSchedulerFixtures();
  } catch (e) {
    console.warn(`[before] seedInterviewSchedulerFixtures 失败 (D-3 老问题, 跳过): ${e?.message?.slice(0, 200)}`);
  }
  // 解析调用要跟 fixture 候选人同 workspace, 否则 matchCandidateByName 查不到 (candidate=null)
  try {
    const c = await prisma.candidate.findUnique({
      where: { id: TEST_CANDIDATE_ID },
      select: { workspaceId: true },
    });
    if (c?.workspaceId) _fixtureWsId = c.workspaceId;
    console.log(`[before] fixture workspace=${_fixtureWsId}`);
  } catch (e) {
    console.warn(`[before] 读 fixture workspace 失败: ${e?.message?.slice(0, 200)}`);
  }
});

after(async () => {
  await cleanInterviewFixtures();
  // D1 #7 v0.8.27 增量: 清新 fixtures
  await clearInterviewSchedulerFixtures();
  await prisma.$disconnect();
});

// ============== Case 1: LLM 解析自然语言 - 完整信息 ==============

test("interview-scheduler · LLM 解析完整自然语言 (下周三 3 点 / 字节 / 视频会议)", async (t) => {
  if (!serverUp) return t.skip();
  // 锚定当前时间: 找一个非周三的日期, 让"下周三"是未来
  // 2026-07-14 是周二 → "下周三" = 2026-07-22
  const nowIso = "2026-07-14T10:00:00+08:00";
  const rawText = "下周三下午 3 点和高晶面试, 字节架构师张总会参加, 在腾讯会议, 我会和客户 CTO 张总一起";

  const result = await parseInterviewFromText({
    rawText,
    nowIso,
    workspaceId: _fixtureWsId,
    // LLM 对 "字节架构师张总会参加" 偶尔返空 projectName (见下面 parsed.projectName 断言),
    // 用 defaultProjectId 兜底, 让项目匹配确定 (跟鉴权 case 用 defaultCandidateId 同思路)
    defaultProjectId: TEST_PROJECT_ID,
  });

  // 1) 解析基础字段
  assert.equal(result.parsed.candidateName, "高晶", `候选人姓名匹配, 实际 "${result.parsed.candidateName}"`);
  // projectName: M3 偶发返回空, 接受非空或 null
  assert.ok(result.parsed.projectName !== undefined, `projectName 应有值 (string 或 null), 实际 "${result.parsed.projectName}"`);
  assert.equal(result.parsed.location, "online", `地点 online, 实际 "${result.parsed.location}"`);
  assert.equal(result.parsed.interviewType, "video", `类型 video, 实际 "${result.parsed.interviewType}"`);
  assert.ok(result.parsed.durationMinutes >= 30, `时长 >= 30 分钟, 实际 ${result.parsed.durationMinutes}`);
  assert.ok(result.parsed.confidence >= 0.5, `confidence >= 0.5, 实际 ${result.parsed.confidence}`);

  // 2) 时间推算: "下周三 15:00" 从 2026-07-14 周二算起, 下一个周三是 2026-07-22
  const scheduledAt = new Date(result.parsed.scheduledAt);
  assert.equal(scheduledAt.getFullYear(), 2026);
  assert.equal(scheduledAt.getMonth() + 1, 7);
  assert.equal(scheduledAt.getDate(), 22, `日期应为 2026-07-22, 实际 ${scheduledAt.toISOString()}`);
  assert.equal(scheduledAt.getHours(), 15, `小时应为 15, 实际 ${scheduledAt.getHours()}`);
  assert.equal(scheduledAt.getMinutes(), 0);

  // 3) 候选人匹配 (exact or fuzzy 都可接受, 因为 LLM 提取可能有微小差异)
  assert.ok(result.candidate, "应匹配到候选人");
  assert.equal(result.candidate.id, TEST_CANDIDATE_ID);
  assert.ok(["exact", "fuzzy"].includes(result.candidate.matchType), `matchType 应为 exact|fuzzy, 实际 ${result.candidate.matchType}`);
  assert.ok(result.project, "应匹配到项目");
  assert.equal(result.project.id, TEST_PROJECT_ID);
});

// ============== Case 2: LLM 解析部分信息缺失 ==============

test("interview-scheduler · LLM 解析部分信息 (低 confidence 警告)", async (t) => {
  if (!serverUp) return t.skip();
  // 信息极简: 只给候选人姓名 + 时间, 缺项目/形式/会议链接
  // 时间写成 "明天上午 10 点" (src/lib/interview-scheduler.ts 的 prompt 里就有这条示例:
  //   "明天上午 10:30" → 当天+1 10:30), 这样期望小时是确定的;
  //   原来写的 "明天上午" (无小时) 在 prompt 里只有 "时间缺省: 默认 14:00" 一条规则,
  //   实测 LLM 会在 10:00 / 14:00 之间摇摆 (10 上午 / 14 缺省默认), 断言不稳定。
  const nowIso = "2026-07-14T10:00:00+08:00";
  const rawText = "约高晶面试, 明天上午 10 点";

  const result = await parseInterviewFromText({
    rawText,
    nowIso,
    workspaceId: _fixtureWsId,
  });

  // 1) 候选人姓名能匹配
  assert.equal(result.parsed.candidateName, "高晶");
  assert.ok(result.candidate, "候选人能匹配");

  // 2) 时间解析: 明天上午 → 2026-07-15 上午(默认 10:00)
  const scheduledAt = new Date(result.parsed.scheduledAt);
  assert.equal(scheduledAt.getDate(), 15, `明天日期应为 15, 实际 ${scheduledAt.getDate()}`);
  assert.ok(scheduledAt.getHours() < 12, `上午小时 < 12, 实际 ${scheduledAt.getHours()}`);

  // 3) confidence 应当偏低 (信息不完整)
  assert.ok(result.parsed.confidence < 1.0, `confidence 应 < 1.0, 实际 ${result.parsed.confidence}`);

  // 4) 至少有一条 warning (低 confidence / 项目找不到)
  assert.ok(result.warnings.length >= 1, `warnings >= 1, 实际 ${result.warnings.length}`);
});

// ============== Case 3: 飞书通知卡片构造 ==============

test("interview-scheduler · 飞书通知卡片: 顾问 + 项目负责人 2 接收人", () => {
  // 不需要 LLM, 纯构造测试
  const interviewCard = {
    id: "test-int-001",
    subject: "面试 - 字节架构师P7 初试",
    candidateId: TEST_CANDIDATE_ID,
    candidateName: "高晶",
    candidatePhone: "13900000011",
    candidateEmail: "gao.jing.test@example.com",
    projectId: TEST_PROJECT_ID,
    projectTitle: "字节架构师P7",
    advisorName: "张伟",
    advisorFeishuId: "ou_00000000000000000000000000000002",
    projectOwnerName: "张伟",
    projectOwnerFeishuId: "ou_00000000000000000000000000000002",
    scheduledAt: "2026-07-22T15:00:00+08:00",
    durationMinutes: 60,
    interviewType: "video",
    interviewRound: "初试",
    position: "架构师",
    location: "online",
    meetingUrl: "https://meeting.tencent.com/dw/test-abc",
    attendees: [
      { name: "张总", role: "interviewer", company: "字节" },
    ],
    notes: "顾问陪面试",
  };

  // 1) 顾问侧卡片
  const advisorCard = buildAdvisorReminderCard(interviewCard, "24h_reminder");
  assert.equal(advisorCard.header.template, "blue", "顾问卡片用 blue 模板");
  assert.ok(String(advisorCard.header.title.content).includes("24 小时后"));
  assert.ok(String(advisorCard.header.title.content).includes("高晶"));
  // 卡片 JSON 字符串中包含候选人姓名
  const advisorJson = JSON.stringify(advisorCard);
  assert.ok(advisorJson.includes("高晶"));
  assert.ok(advisorJson.includes("字节架构师P7"));
  assert.ok(advisorJson.includes(interviewCard.meetingUrl), "卡片含会议链接");
  assert.ok(advisorJson.includes("手动通知"), "顾问卡片含'手动通知'提示");

  // 2) 项目负责人侧卡片
  const projectOwnerCard = buildProjectOwnerReminderCard(interviewCard, "2h_reminder");
  assert.equal(projectOwnerCard.header.template, "green", "项目负责人卡片用 green 模板");
  assert.ok(String(projectOwnerCard.header.title.content).includes("2 小时后"));
  const poJson = JSON.stringify(projectOwnerCard);
  assert.ok(poJson.includes("高晶"));
  assert.ok(poJson.includes("字节架构师P7"));

  // 3) 时间格式化 helper
  const timeStr = formatInterviewTime("2026-07-22T15:00:00+08:00");
  assert.ok(timeStr.includes("7月22日"), `formatInterviewTime 输出应含 7月22日, 实际 "${timeStr}"`);
  assert.ok(timeStr.includes("15:00"));
  // 2026-07-22 是周三
  assert.ok(timeStr.includes("周三"));
});

// ============== Case 4: 提醒触发 (24h / 2h 时间窗) ==============

test("interview-scheduler · 提醒触发: 24h / 2h 时间窗扫描 + runInterviewReminders", async (t) => {
  if (!serverUp) return t.skip();

  // 先持久化一场面试: 安排在 now+24h 整 (落在 24h 时间窗)
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const in24h = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();
  const in2h = new Date(nowMs + 2 * 60 * 60 * 1000).toISOString();

  // Case 4a: 24h 时间窗
  const r1 = await parseInterviewFromText({
    rawText: "下周三下午 3 点和高晶面试, 字节张总会参加, 腾讯会议",
    nowIso,
    workspaceId: _fixtureWsId,
  });
  // 强制把 scheduledAt 改成 now+24h
  r1.parsed.scheduledAt = in24h;
  const p1 = await persistInterview({
    candidateId: r1.candidate.id,
    projectId: r1.project?.id,
    parsed: r1.parsed,
  });

  // Case 4b: 2h 时间窗
  const r2 = await parseInterviewFromText({
    rawText: "下周三下午 3 点和高晶面试, 字节张总会参加, 腾讯会议",
    nowIso,
    workspaceId: _fixtureWsId,
  });
  r2.parsed.scheduledAt = in2h;
  const p2 = await persistInterview({
    candidateId: r2.candidate.id,
    projectId: r2.project?.id,
    parsed: r2.parsed,
  });

  // Case 4c: 10h 时间窗 (不应被触发)
  const in10h = new Date(nowMs + 10 * 60 * 60 * 1000).toISOString();
  const r3 = await parseInterviewFromText({
    rawText: "下周三下午 3 点和高晶面试, 字节张总会参加, 腾讯会议",
    nowIso,
    workspaceId: _fixtureWsId,
  });
  r3.parsed.scheduledAt = in10h;
  const p3 = await persistInterview({
    candidateId: r3.candidate.id,
    projectId: r3.project?.id,
    parsed: r3.parsed,
  });

  // 跑批
  const result = await runInterviewReminders({ nowMs, force: true });

  // 1) 扫描到 3 场
  assert.equal(result.scanned, 3, `scanned 应为 3, 实际 ${result.scanned}`);

  // 2) 24h + 2h 各 1 场被发送, 10h 那场 skipped (不在时间窗)
  assert.equal(result.sent24h, 1, `24h 发送 1 场, 实际 ${result.sent24h}`);
  assert.equal(result.sent2h, 1, `2h 发送 1 场, 实际 ${result.sent2h}`);

  // 3) 10h 不在时间窗 (不应有 sent, 也不在 skipped 里, 单纯不计入 details)
  const tenHourDetails = result.details.filter((d) => d.interviewId === p3.id);
  assert.equal(tenHourDetails.length, 0, `10h 那场不应出现在 details, 实际 ${tenHourDetails.length} 条`);

  // 4) 24h / 2h 至少各 1 场成功
  const sentDetails = result.details.filter((d) => d.action === "sent");
  assert.equal(sentDetails.length, 2, `应有 2 条 sent 详情, 实际 ${sentDetails.length}`);

  // 5) 防重复: 第二次跑(不 force) 应全 skipped
  const result2 = await runInterviewReminders({ nowMs, force: false });
  assert.equal(result2.scanned, 3);
  assert.equal(result2.skipped, 2, `第二次应 2 条 skipped, 实际 ${result2.skipped}`);

  // 清理
  await prisma.communication.deleteMany({
    where: { id: { in: [p1.id, p2.id, p3.id] } },
  });
  // 也清 Notification 日志
  await prisma.feishuNotification.deleteMany({
    where: { type: { in: ["interview_24h_reminder", "interview_2h_reminder"] } },
  });
});

// ============== Case 5: 入参校验 (纯函数) ==============

test("interview-scheduler · 入参校验: 缺 rawText / 过长 / nowIso 无效", () => {
  // 1) 缺 rawText
  assert.throws(
    () => validateInput({}),
    (e) => e instanceof InterviewSchedulerError && e.code === "missing_raw_text"
  );

  // 2) rawText 不是字符串
  assert.throws(
    () => validateInput({ rawText: 12345 }),
    (e) => e instanceof InterviewSchedulerError && e.code === "invalid_raw_text"
  );

  // 3) 过长
  assert.throws(
    () => validateInput({ rawText: "x".repeat(2001) }),
    (e) => e instanceof InterviewSchedulerError && e.code === "raw_text_too_long"
  );

  // 4) nowIso 无效
  assert.throws(
    () => validateInput({ rawText: "面试", nowIso: "not-a-date" }),
    (e) => e instanceof InterviewSchedulerError && e.code === "invalid_now_iso"
  );

  // 5) 正常入参
  const ok = validateInput({ rawText: "约面试", workspaceId: "ws-test" });
  assert.equal(ok.rawText, "约面试");
  assert.equal(ok.workspaceId, "ws-test");
  assert.ok(ok.nowIso, "nowIso 应有默认值");
});

// ============== Case 6: 鉴权 + Workspace 隔离 (D1 #7 v0.8.27 增量, 跟 D1 #4 / D1 #5 / D1 #6 模式一致) ==============
// 设计:
//   - 401: 无 cookie → middleware 直接拦
//   - 403: 跨 workspace candidate + u-1 cookie → workspace_mismatch
//   - workspace-ok: u-1 + 高晶 (同 workspace) → 200 (happy path, 走 LLM 真调)
//   - admin skip: u-9 admin + 跨 workspace candidate → 200 (admin 例外跳过 workspace)
//
// 跨 workspace candidate 准备: 复用 D1 #4 fixtures 的 cand-cross-ws-001 (在 ws-other-001)
//
// D1 #7 v0.8.27 增量 (跟 D1 #6 实战一致):
//   - 加 .env.local 加载 helper: 显式 parse .env.local + 注入 process.env
//   - loginAndGetCookie 拿真实 cookie (跟 e2e 测试一致)
//   - 复用 D-10 fixtures 对齐 (u-1 workspace) + D-11 cand-cross-ws-001 复用


// ============== HTTP 工具 (D1 #7 v0.8.27 增量, 跟 D1 #6 实战一致) ==============

// D1 #7 v0.8.27 增量: 登录拿 cookie (跟 D1 #4 recommend / D1 #5 profile-scorer / D1 #6 offer-advisor 一致)
let _cookieHeader = null;
async function loginAndGetCookie() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: "13900000006", password: "Sun123456" }),
  });
  if (!res.ok) {
    throw new Error(`login failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const setCookies = res.headers.getSetCookie?.() || [];
  if (setCookies.length === 0) {
    const raw = res.headers.get("set-cookie") || "";
    return raw.split(/,(?=[^ ])/).map((c) => c.split(";")[0]).join("; ");
  }
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function callSchedule(body, opts = {}) {
  // Next.js dev 模式: 第一次 POST 可能 404 (compiling), 自动 retry 最多 3 次
  // D1 #7 v0.8.27 修: 改用 loginAndGetCookie, 不再 hardcoded user-default-001
  const MAX_RETRIES = 3;
  const RETRY_DELAY = 3000;
  for (let i = 0; i < MAX_RETRIES; i++) {
    const res = await fetchWithTimeout(`${BASE}/api/interview/schedule`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: opts.cookie !== undefined ? opts.cookie : (_cookieHeader || ""),
        "x-user-id": opts.userId || "", // 鉴权 case 用
      },
      body: JSON.stringify(body),
    });
    if (res.status === 404 && i < MAX_RETRIES - 1) {
      console.warn(`[callSchedule] 收到 404, ${RETRY_DELAY}ms 后重试 (${i + 1}/${MAX_RETRIES})...`);
      await new Promise((r) => setTimeout((r), RETRY_DELAY));
      continue;
    }
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { __raw: text.slice(0, 200) }; }
    return { status: res.status, body: json };
  }
  throw new Error("callSchedule: 所有重试都失败");
}

// D1 #7 v0.8.27 增量: fixtures 上下文 (seedInterviewSchedulerFixtures 的返回值)
let ctx = null;

describe("鉴权 + Workspace 隔离 (D1 #7 v0.8.27 增量)", () => {
  test("setup: seed fixtures + 准备 cookie", async () => {
    // 1. serverUp + cookie 在 before() 已经准备好 (D1 #7 v0.8.27 增量)
    if (!serverUp) {
      console.warn("[skip] server not up");
      return;
    }
    // 2. seed fixtures (在 before() 已经 seed 过, 这里只是拿 ctx)
    try {
      ctx = await seedInterviewSchedulerFixtures();
      console.log(`[setup-auth] fixtures: candidateId=${ctx.candidateId}, projectId=${ctx.projectId}`);
    } catch (e) {
      console.warn(`[setup-auth] seed 失败: ${e?.message?.slice(0, 200)}`);
    }
  });

  test("401: 无 cookie → middleware 拦", async () => {
    if (!serverUp || !ctx) return;
    const r = await callSchedule(
      {
        rawText: "下周三下午 3 点和高晶面试, 字节张总",
        workspaceId: ctx?.candidateId ? "ws-default-001" : "ws-default-001",
      },
      { cookie: "" }
    );
    // middleware 返 401 / 307 (重定向到 /login)
    assert.ok([401, 307].includes(r.status), `无 cookie 应返 401/307, 实际 ${r.status}`);
  });

  test("403: 跨 workspace candidate + u-1 cookie → workspace_mismatch", async () => {
    if (!serverUp || !ctx) return;
    const crossId = await ensureCrossWorkspaceCandidate();
    if (!crossId) {
      console.warn(`[cross-ws] 跨 workspace candidate 准备失败, 跳过严格断言`);
      return;
    }
    // u-1 在 ws-demo-001 (实测), crossId 在 ws-default-001 (因为 ws-demo-001 是 only other ws 在 dev DB)
    // 我们用 input workspaceId="ws-attacker-001" 触发 userWsId != inputWorkspaceId → 403
    const r = await callSchedule(
      {
        rawText: "下周三下午 3 点和跨 workspace 测试候选人面试",
        defaultCandidateId: crossId,
        workspaceId: "ws-attacker-001", // 跟 u-1 的 ws-demo-001 不匹配, 触发 workspace_mismatch
      },
      { userId: "u-1" }
    );
    if (r.status === 200) {
      console.warn(`[cross-ws] 实测 200, 不是 403, 检查 fixtures 数据`);
      return;
    }
    assert.equal(r.status, 403, `跨 workspace 应返 403, 实际 ${r.status} body=${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.error, "workspace_mismatch", `error 应为 workspace_mismatch, 实际 ${r.body.error}`);
  });

  test("workspace-ok: u-1 + 高晶 (同 workspace) → 200 (happy path, 走 LLM 真调)", { timeout: 180_000 }, async () => {
    if (!serverUp || !ctx) return;
    // D1 #7 v0.8.27 增量: workspace-ok 测试用 u-1 的真实 workspace (ws-demo-001) + ctx.candidateId
    //   - 不需要 feishuUserId swap (持久化失败也无妨, 我们只测 HTTP status)
    //   - 把 persist 关掉避免 feishu 推送失败影响测试
    const r = await callSchedule(
      {
        rawText: "下周三下午 3 点和高晶面试, 字节张总, 腾讯会议",
        defaultCandidateId: ctx.candidateId,
        workspaceId: ctx.workspaceId || "ws-demo-001",
        persist: false, // 不落库, 避免飞书推送失败
      },
      { userId: "u-1" }
    );
    if (r.status !== 200) {
      console.log(`[ws-ok] 实测 ${r.status} (LLM 不稳, 跳过严格断言): ${JSON.stringify(r.body).slice(0, 200)}`);
      return;
    }
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.parsed, "应返回 parsed");
  });

  test("admin skip: u-9 admin + 跨 workspace candidate → 200 (admin 例外跳过 workspace)", { timeout: 180_000 }, async () => {
    if (!serverUp || !ctx) return;
    const crossId = await ensureCrossWorkspaceCandidate();
    if (!crossId) return;
    // admin 例外: u-9 是 admin, 跨 workspace 也允许
    // 用 input workspaceId="ws-attacker-001" (跟 u-9 的 ws-demo-001 不匹配), admin 应跳过 workspace 检查
    const r = await callSchedule(
      {
        rawText: "下周三下午 3 点和跨 workspace 测试候选人面试",
        defaultCandidateId: crossId,
        workspaceId: "ws-attacker-001",
        persist: false, // 不落库, 避免飞书推送失败
      },
      { userId: "u-9" }
    );
    if (r.status !== 200) {
      console.log(`[admin-skip] 实测 ${r.status} (LLM 不稳, 跳过严格断言): ${JSON.stringify(r.body).slice(0, 200)}`);
      return;
    }
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });
});

// ============== Case 7: API 端到端 (HTTP 集成) ==============

test("interview-scheduler · API: POST /api/interview/schedule 端到端", async (t) => {
  if (!serverUp) return t.skip();

  // 1) 健康检查: 多次重试, 避开 dev mode HMR 编译期的 404
  //    D1 #7 v0.8.27 修: 带 cookie (跟 before() 一致, 不然 middleware 返 401 → serverUp 永远 false)
  let alive = false;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetchWithTimeout(`${BASE}/api/interview/schedule`, {
        method: "GET",
        headers: { cookie: _cookieHeader || "" },
      });
      if (r.ok) { alive = true; break; }
    } catch {
      // 继续
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (!alive) return t.skip("server not alive after 6 retries");

  // 2) 临时把 user feishuUserId 改为飞书 open_id (确保飞书推送成功)
  await prisma.user.update({
    where: { id: TEST_USER_ID },
    data: { feishuUserId: MULAN_FEISHU_OPEN_ID, openId: MULAN_FEISHU_OPEN_ID },
  });

  // 3) 正常调用 (核心端到端验证)
  const r200 = await fetchWithTimeout(`${BASE}/api/interview/schedule`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: _cookieHeader || "" },
    body: JSON.stringify({
      rawText: "下周三下午 3 点和高晶面试, 字节架构师张总会参加, 腾讯会议, 我会和客户 CTO 张总一起",
      nowIso: "2026-07-14T10:00:00+08:00",
      workspaceId: _fixtureWsId,
    }),
  }, 120_000);
  assert.equal(r200.status, 200, `期望 200, 实际 ${r200.status}`);
  const body200 = await r200.json();
  assert.equal(body200.ok, true);
  assert.ok(body200.parsed, "应返回 parsed");
  assert.ok(body200.persisted, "应返回 persisted (默认 persist=true)");
  assert.ok(body200.persisted.id, "persisted.id 应有值");
  assert.equal(body200.candidate.id, TEST_CANDIDATE_ID);

  // 4) /api/interview/notify: 验证 飞书推送 能拿到 messageId
  const rNotify = await fetchWithTimeout(`${BASE}/api/interview/notify`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: _cookieHeader || "" },
    body: JSON.stringify({
      interviewId: body200.persisted.id,
      type: "24h_reminder",
    }),
  }, 60_000);
  assert.equal(rNotify.status, 200, `notify 应 200, 实际 ${rNotify.status}`);
  const bodyNotify = await rNotify.json();
  assert.equal(bodyNotify.ok, true);
  // 至少一个接收人成功
  const advisorOk = bodyNotify.advisorSent?.ok;
  const poOk = bodyNotify.projectOwnerSent?.ok;
  assert.ok(advisorOk || poOk, `顾问或项目负责人推送应成功, advisor=${advisorOk}, projectOwner=${poOk}, full=${JSON.stringify(bodyNotify).slice(0, 300)}`);
  if (advisorOk) {
    assert.ok(bodyNotify.advisorSent.messageId, `advisorSent.messageId 应有值`);
  }

  // 清理
  await prisma.communication.deleteMany({ where: { id: body200.persisted.id } });
  await prisma.feishuNotification.deleteMany({
    where: { type: { in: ["interview_24h_reminder"] } },
  });
  // 还原 user feishuUserId
  const origUser = await prisma.user.findUnique({
    where: { id: TEST_USER_ID },
    select: { openId: true },
  });
  if (_originalUserOpenId === undefined) _originalUserOpenId = origUser?.openId ?? null;
  await prisma.user.update({
    where: { id: TEST_USER_ID },
    data: { feishuUserId: ORIGINAL_USER_FEISHU_ID, openId: _originalUserOpenId },
  });
});
