-- 面试纪要评估表 (InterviewEvaluation, 2026-12-17) + InterviewScore.source
--
-- 本地 dev.db 历史上没有 _prisma_migrations 表 (用 prisma db push 维护),
-- 沿用 20261215200000_add_report_template 的做法: CREATE TABLE IF NOT EXISTS 幂等可重放。
-- InterviewScore.source 的 ALTER 在 SQLite 不支持 IF NOT EXISTS,
-- 本地/生产应用前先查 PRAGMA table_info("InterviewScore") 是否已有该列。

CREATE TABLE IF NOT EXISTS "InterviewEvaluation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "projectId" TEXT,
    "projectCandidateId" TEXT,
    "interviewId" TEXT,
    "round" INTEGER NOT NULL DEFAULT 1,
    "notes" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "overallScore" INTEGER,
    "recommendation" TEXT,
    "model" TEXT,
    "appliedScoreId" TEXT,
    "appliedAt" DATETIME,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "InterviewEvaluation_candidateId_createdAt_idx" ON "InterviewEvaluation"("candidateId", "createdAt");
CREATE INDEX IF NOT EXISTS "InterviewEvaluation_projectId_idx" ON "InterviewEvaluation"("projectId");
CREATE INDEX IF NOT EXISTS "InterviewEvaluation_interviewId_idx" ON "InterviewEvaluation"("interviewId");

ALTER TABLE "InterviewScore" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual';
