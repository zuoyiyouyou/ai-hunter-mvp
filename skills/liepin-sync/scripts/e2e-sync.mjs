#!/usr/bin/env node
// 「简历采集 → 查重 → 录入」链路端到端验证
// 用法: node skills/liepin-sync/scripts/e2e-sync.mjs <简历文件路径> [--dry]
//
// 流程 (对应插件的交互):
//   1. 解析简历   → 30 字段
//   2. 查重       → 命中 / 不命中
//   3. 录入       → create (不命中时) / 重复时**不自动动作**, 只报告四个可选策略
//   4. 再查重     → 验证第二次必然命中
import fs from "node:fs";
import path from "node:path";
import { parseResume, checkDuplicate, ingest, pdfToBase64 } from "./hunter-api.mjs";

const file = process.argv[2];
const DRY = process.argv.includes("--dry");
if (!file || !fs.existsSync(file)) {
  console.error("用法: node e2e-sync.mjs <简历文件路径> [--dry]");
  process.exit(1);
}

const isPdf = /\.pdf$/i.test(file);

function pick(c) {
  return c && typeof c === "object" ? c : {};
}

async function main() {
  console.log(`=== 简历: ${path.basename(file)} (${isPdf ? "PDF" : "文本"}) ===`);

  // ---------- 1. 解析 ----------
  const t0 = Date.now();
  const parsed = await parseResume(
    isPdf
      ? { source: "pdf", contentBase64: pdfToBase64(file) }
      : { source: "manual", content: fs.readFileSync(file, "utf8") },
  );
  if (!parsed.ok) {
    console.error("解析失败:", parsed.status, JSON.stringify(parsed.body).slice(0, 400));
    process.exit(2);
  }
  const c = pick(parsed.body.candidate);
  console.log(`解析完成 (${parsed.body.parsePath}, ${Date.now() - t0}ms), 置信度=${parsed.body.confidence ?? "n/a"}`);
  console.log(`  姓名=${c.name} 手机=${c.phone} 邮箱=${c.email}`);
  console.log(`  现任=${c.currentCompany || ""} / ${c.currentPosition || ""} 年限=${c.totalWorkYears ?? ""} 城市=${c.location || ""}`);
  console.log(`  学历=${c.education || ""} 期望=${c.expectedPosition || ""}`);
  console.log(`  红旗信号=${JSON.stringify(parsed.body.redFlagSignals || [])}`);

  // ---------- 2. 查重 (第一次) ----------
  const dupBody = {
    name: c.name,
    email: c.email,
    phone: c.phone,
    currentCompany: c.currentCompany,
    currentPosition: c.currentPosition,
  };
  const d1 = await checkDuplicate(dupBody);
  console.log(`\n--- 查重 #1 --- http=${d1.status}`);
  console.log(`  isDuplicate=${d1.body.isDuplicate} matchBy=${d1.body.matchBy ?? "-"} confidence=${d1.body.confidence ?? "-"}`);
  if (d1.body.isDuplicate) {
    console.log(`  命中已有候选人 id=${d1.body.candidate?.id} 姓名=${d1.body.candidate?.name}`);
    console.log(`  原因=${d1.body.reason ?? "-"}`);
  }

  // ---------- 3. 录入 ----------
  if (DRY) {
    console.log("\n[dry] 跳过录入");
  } else if (d1.body.isDuplicate) {
    console.log("\n--- 命中重复, 不自动动作 (同款: 由主理人选四个动作之一) ---");
    console.log("  可选动作:");
    console.log("    a) 更新简历        → ingest(mode=update, candidateId=<已有 id>)");
    console.log("    b) 加入项目        → 关联 ProjectCandidate");
    console.log("    c) 存成附件        → ingest(mode=ingest-batch, dedupStrategy=keep-history-only)");
    console.log("    d) 不入库          → 跳过");
  } else {
    console.log("\n--- 录入 (mode=create) ---");
    const ing = await ingest({ candidate: c, mode: "create" });
    console.log(`  http=${ing.status} action=${ing.body.action} id=${ing.body.id ?? "-"}`);
    if (!ing.ok) console.log("  明细:", JSON.stringify(ing.body).slice(0, 300));
  }

  // ---------- 4. 再查重 ----------
  const d2 = await checkDuplicate(dupBody);
  console.log(`\n--- 查重 #2 (录入后) --- http=${d2.status}`);
  console.log(`  isDuplicate=${d2.body.isDuplicate} matchBy=${d2.body.matchBy ?? "-"} confidence=${d2.body.confidence ?? "-"}`);
  if (d2.body.isDuplicate) {
    console.log(`  命中 id=${d2.body.candidate?.id} 姓名=${d2.body.candidate?.name}`);
  }
}

main().catch((e) => {
  console.error("链路异常:", e?.message || e);
  process.exit(3);
});
