-- 推荐报告来源 (AI 生成 / 手动上传已有报告) + 附件关联到报告 (2026-12-29)
--
-- 背景: AI 生成只是推荐报告的一种来源; 顾问也可能直接把做好的推荐报告 (Word / PDF)
--       录入系统, 走同样的报告列表 / 详情页 / 登记推荐 / 审核反馈流程。
-- 纯新增列, 不动现有表结构 (SQLite ALTER TABLE ADD COLUMN 安全, 不重建表)。
-- 历史数据: source 默认 'ai' (旧报告都是 AI 生成); CandidateAttachment.reportId 为空。

ALTER TABLE "FcgRecommendReport" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'ai';

ALTER TABLE "CandidateAttachment" ADD COLUMN "reportId" TEXT;

CREATE INDEX "CandidateAttachment_reportId_idx" ON "CandidateAttachment"("reportId");

-- 注: SQLite 不支持 ALTER TABLE ADD CONSTRAINT, 外键约束由 prisma db push / init-db 的建表语句保证。
