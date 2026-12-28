-- 报告模板表 (ReportTemplate, 2026-12-15)
--
-- 纯新增表, 不动现有表结构。沿用 20261130120000_add_interview_score 的做法:
-- 本地 dev.db 没有 _prisma_migrations 表 (历史上用 prisma db push 维护),
-- CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS 可幂等直接执行。

CREATE TABLE IF NOT EXISTS "ReportTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "docxBase64" TEXT NOT NULL,
    "docxText" TEXT,
    "filenamePattern" TEXT,
    "parsedFields" TEXT,
    "contentSections" TEXT,
    "placeholders" TEXT,
    "ownerId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "ReportTemplate_workspaceId_idx" ON "ReportTemplate"("workspaceId");
CREATE INDEX IF NOT EXISTS "ReportTemplate_status_idx" ON "ReportTemplate"("status");
