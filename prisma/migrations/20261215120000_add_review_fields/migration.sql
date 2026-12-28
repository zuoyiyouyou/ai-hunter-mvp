-- 项目职位审核 + 推荐报告审核字段 (2026-12-15)
--
-- 纯新增列, 不动现有表结构 (SQLite ALTER TABLE ADD COLUMN 安全, 不重建表)。
-- 历史数据默认 approved: 生产已有项目/推荐不由新审核流程倒查。
-- 新写入的初始状态由 API (POST /api/advisor/projects、POST /api/recommendations 等)
-- 显式计算后覆盖默认值。

ALTER TABLE "Project" ADD COLUMN "reviewStatus" TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE "Project" ADD COLUMN "reviewedById" TEXT;
ALTER TABLE "Project" ADD COLUMN "reviewedAt" DATETIME;
ALTER TABLE "Project" ADD COLUMN "reviewNote" TEXT;

CREATE INDEX "Project_reviewStatus_idx" ON "Project"("reviewStatus");

ALTER TABLE "Recommendation" ADD COLUMN "reviewStatus" TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE "Recommendation" ADD COLUMN "reviewedById" TEXT;
ALTER TABLE "Recommendation" ADD COLUMN "reviewedAt" DATETIME;
ALTER TABLE "Recommendation" ADD COLUMN "reviewNote" TEXT;

CREATE INDEX "Recommendation_reviewStatus_idx" ON "Recommendation"("reviewStatus");
