-- AI Hunter · FcgRecommendReport v0.8.50 v1.1 SQL migration
-- 维护者 8/17 13:50 拍板 (M2-#5 + M4 阶段二)
-- v1.1 加 3 维度: A 画像匹配度 + B 面试进度 + B Offer 概率
--
-- 铁律 (D-67 + v0.8.43 commit message): prisma 4.16.2 db push 不识别新 model 缓存, dev/lh 端 SQL 手动跑
-- 跑法: pnpm22 prisma db execute --file=scripts/migrate-fcg-v11.sql --schema=./prisma/schema.prisma
-- 或 (SQLite 直接): sqlite3 prisma/prisma/dev.db < scripts/migrate-fcg-v11.sql
--
-- 4 字段 + 2 索引:
--   profileMatch         Int?     0-100 画像匹配度 (来自 Assessment 表 5 维平均)
--   interviewStage       String?  "sourced" | "screened" | "interviewed" | "offered" | "hired" | "onJob" | "rejected" | "closed"
--   offerProbability     Float?   0-1 Offer 概率 (LLM 预测)
--   offerProbabilityModel String?  预测用的 LLM model
--   offerProbabilityReason String?  预测理由 (1-2 句)
--   索引: profileMatch, offerProbability

ALTER TABLE FcgRecommendReport ADD COLUMN profileMatch INTEGER;
ALTER TABLE FcgRecommendReport ADD COLUMN interviewStage TEXT;
ALTER TABLE FcgRecommendReport ADD COLUMN offerProbability REAL;
ALTER TABLE FcgRecommendReport ADD COLUMN offerProbabilityModel TEXT;
ALTER TABLE FcgRecommendReport ADD COLUMN offerProbabilityReason TEXT;

CREATE INDEX IF NOT EXISTS "FcgRecommendReport_profileMatch_idx" ON "FcgRecommendReport"("profileMatch");
CREATE INDEX IF NOT EXISTS "FcgRecommendReport_offerProbability_idx" ON "FcgRecommendReport"("offerProbability");

-- 验证
-- SELECT name FROM pragma_table_info('FcgRecommendReport') WHERE name LIKE '%Match%' OR name LIKE '%Probability%' OR name LIKE '%Stage%';
