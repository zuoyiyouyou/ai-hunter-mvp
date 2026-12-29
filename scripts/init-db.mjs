#!/usr/bin/env node
// init-db.mjs — 一次性 SQLite schema 初始化
// 走 node:sqlite 内置模块,无 prisma CLI 依赖,无 libssl1.1 依赖,几秒钟搞定
// 基于 prisma/schema.prisma 反向翻译成 CREATE TABLE
//
// 用法:node init-db.mjs [/path/to/db]
//   路径优先级: 命令行参数 > DB_PATH 环境变量 > DATABASE_URL (file: 开头) > ./prisma/dev.db
//
// 2026-12-13 (开源适配): 原来默认路径写死 '/app/data/ai-hunter.db' (容器内路径),
//   拿到 .env 里 DATABASE_URL=file:./prisma/dev.db 的机器上直接 ENOENT 起不来。
//   现在自动加载 .env 并按 DATABASE_URL 解析, 容器/本地都能跑。

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 项目根 (脚本在 scripts/ 下) 与 schema.prisma 所在目录 —— Prisma 解析 file: 相对路径的基准
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_DIR = resolve(PROJECT_ROOT, 'prisma');

// 自动加载项目根的 .env (node 21.7+); 没有这个文件也不该报错
try { process.loadEnvFile?.(); } catch { /* 没有 .env 就走下面的兜底 */ }

function resolveDbPath() {
  const arg = process.argv[2];
  if (arg) return arg;
  if (process.env.DB_PATH) return process.env.DB_PATH;
  const url = process.env.DATABASE_URL;
  if (url && url.startsWith("file:")) {
    let p = url.slice("file:".length);
    // ⚠️ 必须相对 **schema.prisma 所在目录** 解析 —— Prisma CLI 与 Prisma Client 都是这个规则,
    //    跟进程 cwd 无关。基准搞错的话, init-db 建的库和 Prisma 读的是两个不同的文件,
    //    表现是"初始化说建好了, 但登录一直提示密码错误"。
    if (!p.startsWith("/")) p = resolve(SCHEMA_DIR, p);
    return p;
  }
  return resolve(SCHEMA_DIR, 'dev.db');
}

const DB_PATH = resolveDbPath();

// 确保父目录存在
mkdirSync(dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// =========================================================
// 表结构(对应 prisma/schema.prisma)
// =========================================================

const TABLES = [
  // 2026-12-28: 由 prisma db push 后的规范库 sqlite_master 自动导出 (75 张表),
  // 跟当前 prisma/schema.prisma 对齐; 后续改 schema 后请重新导出, 不要手改.
  `CREATE TABLE IF NOT EXISTS "Assessment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "projectId" TEXT,
    "skillMatchScore" INTEGER,
    "experienceMatchScore" INTEGER,
    "techDepthScore" INTEGER,
    "educationScore" INTEGER,
    "potentialScore" INTEGER,
    "overallScore" INTEGER,
    "recommendationLevel" TEXT,
    "hardPassRate" REAL,
    "experienceScoreV2" INTEGER,
    "traitScore" INTEGER,
    "weightedOverall" INTEGER,
    "matchBreakdown" TEXT,
    "keySignalHits" TEXT NOT NULL,
    "redFlagHits" TEXT NOT NULL,
    "strengths" TEXT NOT NULL,
    "weaknesses" TEXT NOT NULL,
    "interviewQuestions" TEXT,
    "summary" TEXT,
    "recommendedAction" TEXT,
    "model" TEXT,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Assessment_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "AuditLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "method" TEXT,
    "path" TEXT,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "oldValue" TEXT,
    "newValue" TEXT,
    "statusCode" INTEGER,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "durationMs" INTEGER,
    "errorMsg" TEXT,
    "resource" TEXT,
    "metadata" TEXT,
    "ip" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Candidate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "gender" TEXT,
    "age" INTEGER,
    "location" TEXT,
    "currentCompany" TEXT,
    "currentPosition" TEXT,
    "currentLevel" TEXT,
    "currentSalary" REAL,
    "expectedSalary" REAL,
    "totalWorkYears" REAL,
    "workExperiences" TEXT,
    "projectExperiences" TEXT,
    "skills" TEXT NOT NULL,
    "techStack" TEXT,
    "education" TEXT,
    "careerTimeline" TEXT,
    "careerGaps" TEXT,
    "languages" TEXT NOT NULL,
    "certifications" TEXT NOT NULL,
    "managementExp" TEXT,
    "industryExp" TEXT NOT NULL,
    "companyTierHistory" TEXT NOT NULL,
    "businessFocus" TEXT NOT NULL,
    "softSkillsSignals" TEXT NOT NULL,
    "potentialSignals" TEXT NOT NULL,
    "redFlagSignals" TEXT NOT NULL,
    "rawResumeText" TEXT,
    "sourceUrl" TEXT,
    "rawResumeHistory" TEXT,
    "mergedFromCandidateId" TEXT,
    "dedupedAt" DATETIME,
    "tags" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "favorite" BOOLEAN NOT NULL DEFAULT false,
    "candidateType" TEXT NOT NULL DEFAULT 'resume',
    "autoRegenerateOnJoin" BOOLEAN NOT NULL DEFAULT false,
    "originalOwnerId" TEXT,
    "ownerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Candidate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Candidate_originalOwnerId_fkey" FOREIGN KEY ("originalOwnerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Candidate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "CandidateAttachment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "storageBackend" TEXT NOT NULL DEFAULT 'local',
    "sizeBytes" INTEGER NOT NULL,
    "mimeType" TEXT,
    "uploadedById" TEXT,
    "notes" TEXT,
    "reportId" TEXT,
    "uploadedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CandidateAttachment_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "CandidateAttachment_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "FcgRecommendReport" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "CandidateFavoriteFolder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "parentId" TEXT,
    "shareScope" TEXT NOT NULL DEFAULT 'private',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "CandidateFavoriteItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "folderId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "CandidatePreference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "confidence" REAL NOT NULL,
    "sourceCommunicationId" TEXT,
    "evidence" TEXT,
    "source" TEXT NOT NULL DEFAULT 'ai',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CandidatePreference_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "CandidateView" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "viewedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Channel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'enabled',
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Client" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "industry" TEXT,
    "size" TEXT,
    "funding" TEXT,
    "tag" TEXT NOT NULL DEFAULT 'PS',
    "health" TEXT NOT NULL DEFAULT 'GOOD',
    "favorite" BOOLEAN NOT NULL DEFAULT false,
    "keyContact" TEXT,
    "revenue" TEXT,
    "source" TEXT NOT NULL DEFAULT 'unknown',
    "invoiceTitle" TEXT,
    "address" TEXT,
    "bankName" TEXT,
    "bankAccount" TEXT,
    "taxId" TEXT,
    "financePhone" TEXT,
    "website" TEXT,
    "financeEmail" TEXT,
    "maintainerId" TEXT,
    "orgStage" TEXT,
    "decisionStyle" TEXT,
    "reportingLine" TEXT,
    "incentiveStructure" TEXT,
    "cultureKeywords" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Client_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Client_maintainerId_fkey" FOREIGN KEY ("maintainerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ClientContact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "position" TEXT,
    "notes" TEXT,
    "ownerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientContact_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ClientContact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ClientContactLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "contactId" TEXT,
    "type" TEXT NOT NULL DEFAULT 'note',
    "content" TEXT NOT NULL,
    "contactedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "ClientMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'viewer',
    "accessLevel" TEXT NOT NULL DEFAULT 'name_only',
    "invitedById" TEXT,
    "invitedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClientMember_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ClientMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ClientView" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "viewedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Communication" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'call',
    "subject" TEXT,
    "content" TEXT,
    "audioUrl" TEXT,
    "durationSec" INTEGER,
    "transcript" TEXT,
    "aiSummary" TEXT,
    "direction" TEXT,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "projectId" TEXT,
    "stage" TEXT,
    "calendarEventId" TEXT,
    "calendarSyncedAt" DATETIME,
    "calendarSyncStatus" TEXT,
    CONSTRAINT "Communication_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Communication_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "CompanySetting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "shortName" TEXT,
    "companyUrl" TEXT,
    "meetingRoomRememberUsername" BOOLEAN NOT NULL DEFAULT true,
    "loginLogo" TEXT,
    "navLogo" TEXT,
    "favicon" TEXT,
    "loginCarousel" TEXT,
    "loginBackground" TEXT,
    "defaultLanguage" TEXT NOT NULL DEFAULT 'zh-CN',
    "weekStart" TEXT NOT NULL DEFAULT 'monday',
    "dateFormat" TEXT NOT NULL DEFAULT 'YYYY/MM/DD',
    "resumeDateFormatEn" TEXT NOT NULL DEFAULT 'Jan 2024',
    "timeFormat" TEXT NOT NULL DEFAULT '24h',
    "fiscalYearStartMonth" INTEGER NOT NULL DEFAULT 1,
    "themeNavBgColor" TEXT NOT NULL DEFAULT '#4f46e5',
    "themeSidebarBgColor" TEXT NOT NULL DEFAULT '#ffffff',
    "themeDarkLogo" TEXT,
    "themeAllowUserCustom" BOOLEAN NOT NULL DEFAULT true,
    "calendarDefaultView" TEXT NOT NULL DEFAULT 'week',
    "calendarTaskReminder" INTEGER NOT NULL DEFAULT 15,
    "calendarTaskShare" TEXT NOT NULL DEFAULT 'private',
    "updatedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Contract" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "projectId" TEXT,
    "title" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "startDate" DATETIME,
    "endDate" DATETIME,
    "fileUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdById" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Contract_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Contract_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Contract_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "CronExecution" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobId" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'running',
    "output" TEXT,
    "errorMsg" TEXT,
    "tokensUsed" INTEGER,
    "durationMs" INTEGER,
    CONSTRAINT "CronExecution_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "CronJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "CronJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "schedule" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "userId" TEXT NOT NULL,
    "lastRunAt" DATETIME,
    "lastRunStatus" TEXT,
    "nextRunAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Dictionary" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "category" TEXT NOT NULL,
    "parentId" TEXT,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT,
    "order" INTEGER NOT NULL DEFAULT 0,
    "isLeaf" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'enabled',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Education" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "startDate" TEXT,
    "endDate" TEXT,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "school" TEXT NOT NULL,
    "degree" TEXT,
    "major" TEXT,
    "schoolTier" TEXT,
    "location" TEXT,
    "gpa" TEXT,
    "honors" TEXT,
    "courses" TEXT,
    "source" TEXT,
    "aiExtracted" BOOLEAN NOT NULL DEFAULT false,
    "aiConfidence" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Education_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "EmailTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "industry" TEXT,
    "tags" TEXT,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EmailTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "EmailTemplate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ErrorLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "level" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "stack" TEXT,
    "userId" TEXT,
    "url" TEXT,
    "method" TEXT,
    "statusCode" INTEGER,
    "userAgent" TEXT,
    "fingerprint" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "feishuNotified" BOOLEAN NOT NULL DEFAULT false,
    "feishuNotifyCount" INTEGER NOT NULL DEFAULT 0,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "resolvedBy" TEXT,
    "resolvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "ExtensionToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "scopes" TEXT NOT NULL DEFAULT 'dup:check,candidate:create',
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "lastUsedAt" DATETIME,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "FcgRecommendReport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "projectId" TEXT,
    "clientName" TEXT NOT NULL,
    "jobTitle" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sections" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'ai',
    "overallScore" INTEGER,
    "matchScore" INTEGER,
    "recommendation" TEXT NOT NULL,
    "confidence" REAL,
    "strengths" TEXT,
    "concerns" TEXT,
    "profileMatch" INTEGER,
    "interviewStage" TEXT,
    "offerProbability" REAL,
    "offerProbabilityModel" TEXT,
    "offerProbabilityReason" TEXT,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL,
    "completionTokens" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "workspaceId" TEXT NOT NULL,
    CONSTRAINT "FcgRecommendReport_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "FcgRecommendReport_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "FcgRecommendReport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "FeishuIntegration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "appSecret" TEXT NOT NULL,
    "corpId" TEXT,
    "notifyOn" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "installedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "FeishuNotification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "type" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "feishuMsgId" TEXT,
    "errorMsg" TEXT,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Interview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectCandidateId" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "type" TEXT NOT NULL DEFAULT 'onsite',
    "scheduledAt" DATETIME NOT NULL,
    "durationMin" INTEGER NOT NULL DEFAULT 60,
    "location" TEXT,
    "interviewerIds" TEXT,
    "interviewerNames" TEXT,
    "kpiUserId" TEXT,
    "feedback" TEXT,
    "score" INTEGER,
    "recommendation" TEXT,
    "dimensions" TEXT,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "communicationId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Interview_projectCandidateId_fkey" FOREIGN KEY ("projectCandidateId") REFERENCES "ProjectCandidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "InterviewEvaluation" (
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InterviewEvaluation_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "InterviewScore" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "projectId" TEXT,
    "round" INTEGER NOT NULL DEFAULT 1,
    "interviewer" TEXT,
    "interviewedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "collaboration" INTEGER,
    "resilience" INTEGER,
    "innovation" INTEGER,
    "cultureFit" INTEGER,
    "note" TEXT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InterviewScore_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "Invoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "taxRate" REAL NOT NULL DEFAULT 0.06,
    "taxAmount" REAL NOT NULL DEFAULT 0,
    "kind" TEXT,
    "dueDate" DATETIME,
    "invoiceTitle" TEXT,
    "invoiceType" TEXT,
    "taxNo" TEXT,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "requestedById" TEXT NOT NULL,
    "requestedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "financeApprovedById" TEXT,
    "financeApprovedAt" DATETIME,
    "issuedAt" DATETIME,
    "paidAt" DATETIME,
    "paidAmount" REAL,
    "refundAmount" REAL,
    "refundedAt" DATETIME,
    "refundNote" TEXT,
    "note" TEXT,
    "invoiceNumber" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Invoice_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invoice_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invoice_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invoice_financeApprovedById_fkey" FOREIGN KEY ("financeApprovedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "InvoiceAllocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceId" TEXT NOT NULL,
    "userId" TEXT,
    "userName" TEXT,
    "percent" REAL,
    "amount" REAL,
    "payStep" INTEGER NOT NULL DEFAULT 1,
    "paidAt" DATETIME,
    "note" TEXT,
    "clawbackAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvoiceAllocation_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "InvoiceOffer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceId" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvoiceOffer_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InvoiceOffer_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "InvoicePayment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceId" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "paidAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvoicePayment_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "InvoiceRefund" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "invoiceId" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "refundedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvoiceRefund_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "JobApplication" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shareId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "candidatePhone" TEXT,
    "candidateEmail" TEXT,
    "resumeText" TEXT,
    "message" TEXT,
    "source" TEXT NOT NULL DEFAULT 'job_share',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "JobApplication_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "JobShare" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "JobShare" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "jdText" TEXT NOT NULL,
    "shareToken" TEXT NOT NULL,
    "hideCompany" BOOLEAN NOT NULL DEFAULT true,
    "hideAddress" BOOLEAN NOT NULL DEFAULT true,
    "region" TEXT,
    "expiresAt" DATETIME,
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "applyCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "KnowledgeEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "tags" TEXT,
    "source" TEXT,
    "confidence" INTEGER NOT NULL DEFAULT 80,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT NOT NULL,
    "metadata" TEXT,
    "deletedAt" DATETIME,
    "deletedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KnowledgeEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "KnowledgeEntry_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "KnowledgeVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "entryId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "changedById" TEXT NOT NULL,
    "changeNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KnowledgeVersion_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "KnowledgeEntry" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "KnowledgeVersion_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "LLMKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "modelId" TEXT NOT NULL,
    "keyCipher" TEXT NOT NULL,
    "keyHint" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "quotaMonthlyTokens" INTEGER,
    "usedTokens" INTEGER NOT NULL DEFAULT 0,
    "lastResetMonth" INTEGER,
    "alertSent80" BOOLEAN NOT NULL DEFAULT false,
    "alertSent95" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDead" BOOLEAN NOT NULL DEFAULT false,
    "deadReason" TEXT,
    "lastUsedAt" DATETIME,
    "lastErrorAt" DATETIME,
    "lastErrorMsg" TEXT,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LLMKey_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "LLMModel" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "LLMModel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "providerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT,
    "contextWindow" INTEGER NOT NULL DEFAULT 8192,
    "supportsJson" BOOLEAN NOT NULL DEFAULT true,
    "supportsStream" BOOLEAN NOT NULL DEFAULT true,
    "supportsTools" BOOLEAN NOT NULL DEFAULT false,
    "hasThinking" BOOLEAN NOT NULL DEFAULT false,
    "defaultTemperature" REAL DEFAULT 0.3,
    "defaultMaxTokens" INTEGER DEFAULT 4000,
    "useCases" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LLMModel_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "LLMProvider" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "LLMProvider" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "apiFormat" TEXT NOT NULL,
    "baseURL" TEXT,
    "description" TEXT,
    "iconUrl" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "LLMUsage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "keyId" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "errorMsg" TEXT,
    "modelName" TEXT,
    "providerName" TEXT,
    "caller" TEXT,
    "candidateId" TEXT,
    "projectId" TEXT,
    "userId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LLMUsage_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "LLMKey" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "LLMUsageLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "keyId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL,
    "completionTokens" INTEGER NOT NULL,
    "totalTokens" INTEGER NOT NULL,
    "success" BOOLEAN NOT NULL,
    "errorCode" TEXT,
    "latencyMs" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "MCPSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientName" TEXT,
    "clientVersion" TEXT,
    "lastActiveAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" TEXT
)`,
  `CREATE TABLE IF NOT EXISTS "MCPTransport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "transportType" TEXT NOT NULL DEFAULT 'sse',
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" DATETIME
)`,
  `CREATE TABLE IF NOT EXISTS "MappingCompany" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 2,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "MappingTarget" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currentRole" TEXT,
    "contact" TEXT,
    "source" TEXT,
    "status" TEXT NOT NULL DEFAULT 'untouched',
    "candidateId" TEXT,
    "note" TEXT,
    "tags" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MappingTarget_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "MappingCompany" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MappingTarget_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "Offer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "clientId" TEXT,
    "position" TEXT NOT NULL,
    "salary" REAL NOT NULL,
    "startDate" DATETIME,
    "expireDate" DATETIME,
    "fee" REAL,
    "feeRate" REAL,
    "salaryStructure" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "resignStatus" TEXT,
    "invoiceId" TEXT,
    "createdById" TEXT NOT NULL,
    "ownerConsultantId" TEXT,
    "statusHistory" TEXT DEFAULT '[]',
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Offer_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Offer_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Offer_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Offer_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Offer_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Offer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "Okr" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "periodStart" DATETIME NOT NULL,
    "periodEnd" DATETIME NOT NULL,
    "objective" TEXT NOT NULL,
    "keyResults" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "progress" REAL NOT NULL DEFAULT 0,
    "health" TEXT NOT NULL DEFAULT 'on_track',
    "autoTrack" BOOLEAN NOT NULL DEFAULT true,
    "trackingRules" TEXT,
    "pushedFeishu" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Okr_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Okr_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "PasswordResetToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "phone" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME,
    "deliveredBy" TEXT,
    "deliveredAt" DATETIME,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "clientId" TEXT,
    "jdText" TEXT,
    "jdParsed" TEXT,
    "jobBrief" TEXT,
    "profileRaw" TEXT,
    "profile" TEXT,
    "profilePresetId" TEXT,
    "budget" REAL,
    "feePercent" REAL,
    "stage" TEXT NOT NULL DEFAULT 'sourced',
    "status" TEXT NOT NULL DEFAULT 'active',
    "stalledDays" INTEGER NOT NULL DEFAULT 0,
    "favorite" BOOLEAN NOT NULL DEFAULT false,
    "clientContact" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'P1',
    "industry" TEXT,
    "jobFunction" TEXT,
    "city" TEXT,
    "address" TEXT,
    "feeRate" REAL,
    "guaranteeMonths" INTEGER,
    "dateNeeded" DATETIME,
    "exclusivity" BOOLEAN NOT NULL DEFAULT false,
    "companySize" TEXT,
    "urgentReason" TEXT,
    "salaryMin" REAL,
    "salaryMax" REAL,
    "highlight" TEXT,
    "ownerId" TEXT NOT NULL,
    "reviewStatus" TEXT NOT NULL DEFAULT 'approved',
    "isShared" BOOLEAN NOT NULL DEFAULT false,
    "reviewedById" TEXT,
    "reviewedAt" DATETIME,
    "reviewNote" TEXT,
    "mainConsultantId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncedAt" DATETIME,
    CONSTRAINT "Project_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Project_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Project_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Project_mainConsultantId_fkey" FOREIGN KEY ("mainConsultantId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ProjectCandidate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'sourced',
    "assessmentId" TEXT,
    "stageHistory" TEXT,
    "profileRegeneratedAt" DATETIME,
    "profileData" TEXT,
    "outcome" TEXT,
    "outcomeReason" TEXT,
    "outcomeAt" DATETIME,
    "onboardDate" DATETIME,
    "probationEndDate" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectCandidate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProjectCandidate_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProjectCandidate_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ProjectCandidateStageEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectCandidateId" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT NOT NULL,
    "note" TEXT,
    "byUserId" TEXT NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectCandidateStageEvent_projectCandidateId_fkey" FOREIGN KEY ("projectCandidateId") REFERENCES "ProjectCandidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProjectCandidateStageEvent_byUserId_fkey" FOREIGN KEY ("byUserId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ProjectExperience" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "startDate" TEXT,
    "endDate" TEXT,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "role" TEXT,
    "company" TEXT,
    "industry" TEXT,
    "description" TEXT,
    "achievements" TEXT,
    "techStack" TEXT,
    "teamSize" INTEGER,
    "source" TEXT,
    "aiExtracted" BOOLEAN NOT NULL DEFAULT false,
    "aiConfidence" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectExperience_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ProjectMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'consultant',
    "joinedById" TEXT NOT NULL,
    "joinedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "Recommendation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "reportUrl" TEXT,
    "sentAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'sent',
    "sentById" TEXT NOT NULL,
    "reviewStatus" TEXT NOT NULL DEFAULT 'approved',
    "reviewedById" TEXT,
    "reviewedAt" DATETIME,
    "reviewNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Recommendation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Recommendation_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "RecommendationFeedback" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "recommendationId" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "rejectReason" TEXT,
    "rejectNote" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecommendationFeedback_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "Recommendation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "Reminder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'other',
    "note" TEXT,
    "remindAt" DATETIME NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "targetName" TEXT,
    "ownerId" TEXT NOT NULL,
    "assigneeId" TEXT,
    "completedAt" DATETIME,
    "completedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Report" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "contentString" TEXT,
    "projectId" TEXT,
    "candidateId" TEXT,
    "pushedFeishu" BOOLEAN NOT NULL DEFAULT false,
    "pushedAt" DATETIME,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Report_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "ReportTemplate" (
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
)`,
  `CREATE TABLE IF NOT EXISTS "SessionEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "traceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "agentName" TEXT,
    "jobId" TEXT,
    "payload" TEXT NOT NULL,
    "payloadTruncated" BOOLEAN NOT NULL DEFAULT false,
    "durationMs" INTEGER,
    "status" TEXT,
    "errorMsg" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "StageAdviceLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectCandidateId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "currentStage" TEXT NOT NULL,
    "suggestedStage" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "confidence" REAL NOT NULL,
    "alert" TEXT,
    "hrDecision" TEXT,
    "hrDecisionAt" DATETIME,
    "finalStage" TEXT,
    "hrDecisionReasonCode" TEXT,
    "hrDecisionReason" TEXT,
    "llmModel" TEXT NOT NULL,
    "llmLatencyMs" INTEGER NOT NULL,
    "llmTokensInput" INTEGER NOT NULL,
    "llmTokensOutput" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "TalentProfilePreset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT,
    "rawText" TEXT NOT NULL,
    "profile" TEXT NOT NULL,
    "isBuiltIn" BOOLEAN NOT NULL DEFAULT true,
    "workspaceId" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "Task" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "dueDate" DATETIME,
    "completedAt" DATETIME,
    "priority" INTEGER NOT NULL DEFAULT 5,
    "status" TEXT NOT NULL DEFAULT 'NEEDS-ACTION',
    "assigneeId" TEXT,
    "candidateId" TEXT,
    "ownerId" TEXT NOT NULL,
    "externalUid" TEXT,
    "externalEtag" TEXT,
    "externalCalendarUrl" TEXT,
    "externalSyncedAt" DATETIME,
    "externalSyncStatus" TEXT DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Task_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "TaskWatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatar" TEXT,
    "role" TEXT NOT NULL DEFAULT 'advisor',
    "workspaceId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "feishuUserId" TEXT,
    "feishuUnionId" TEXT,
    "openId" TEXT,
    "title" TEXT,
    "phone" TEXT,
    "passwordHash" TEXT,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "lastPasswordChangeAt" DATETIME,
    "managerId" TEXT,
    "initials" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "User_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "UserPreference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "thinkingMode" TEXT NOT NULL DEFAULT 'adaptive',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "UserRole" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "WorkExperience" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "candidateId" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "startDate" TEXT,
    "endDate" TEXT,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "company" TEXT NOT NULL,
    "position" TEXT,
    "department" TEXT,
    "location" TEXT,
    "description" TEXT,
    "achievements" TEXT,
    "salary" TEXT,
    "reasonForLeaving" TEXT,
    "source" TEXT,
    "aiExtracted" BOOLEAN NOT NULL DEFAULT false,
    "aiConfidence" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkExperience_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "Workspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "feishuCorpId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "XiaoyouChatMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "imageUrl" TEXT,
    "toolCalls" TEXT,
    "toolName" TEXT,
    "toolCallId" TEXT,
    "source" TEXT NOT NULL DEFAULT 'web',
    "feishuChatId" TEXT,
    "feishuMsgId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS "XiaoyouNote" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "candidateId" TEXT,
    "projectId" TEXT,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "tags" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "metadata" TEXT,
    "deletedAt" DATETIME,
    "deletedBy" TEXT,
    "lastEditorId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "XiaoyouNote_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_lastEditorId_fkey" FOREIGN KEY ("lastEditorId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "XiaoyouSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT,
    "summary" TEXT,
    "turns" TEXT NOT NULL DEFAULT '[]',
    "tokenCount" INTEGER NOT NULL DEFAULT 0,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "candidateId" TEXT,
    "projectId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "XiaoyouSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
  `CREATE TABLE IF NOT EXISTS "XiaoyouSessionEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "XiaoyouSessionEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "XiaoyouSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
)`,
];

const INDEXES = [
  // 2026-12-28: 同上, 由规范库 sqlite_master 自动导出 (226 个命名索引).
  `CREATE INDEX IF NOT EXISTS "Assessment_candidateId_idx" ON "Assessment"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "Assessment_projectId_idx" ON "Assessment"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "AuditLog_action_idx" ON "AuditLog"("action")`,
  `CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "AuditLog_resourceType_resourceId_idx" ON "AuditLog"("resourceType", "resourceId")`,
  `CREATE INDEX IF NOT EXISTS "AuditLog_userId_idx" ON "AuditLog"("userId")`,
  `CREATE INDEX IF NOT EXISTS "AuditLog_workspaceId_action_idx" ON "AuditLog"("workspaceId", "action")`,
  `CREATE INDEX IF NOT EXISTS "Candidate_email_idx" ON "Candidate"("email")`,
  `CREATE INDEX IF NOT EXISTS "Candidate_mergedFromCandidateId_idx" ON "Candidate"("mergedFromCandidateId")`,
  `CREATE INDEX IF NOT EXISTS "Candidate_name_idx" ON "Candidate"("name")`,
  `CREATE INDEX IF NOT EXISTS "Candidate_phone_idx" ON "Candidate"("phone")`,
  `CREATE INDEX IF NOT EXISTS "Candidate_workspaceId_idx" ON "Candidate"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "CandidateAttachment_candidateId_idx" ON "CandidateAttachment"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "CandidateAttachment_candidateId_type_idx" ON "CandidateAttachment"("candidateId", "type")`,
  `CREATE INDEX IF NOT EXISTS "CandidateAttachment_reportId_idx" ON "CandidateAttachment"("reportId")`,
  `CREATE INDEX IF NOT EXISTS "CandidateFavoriteFolder_parentId_idx" ON "CandidateFavoriteFolder"("parentId")`,
  `CREATE INDEX IF NOT EXISTS "CandidateFavoriteFolder_workspaceId_ownerId_idx" ON "CandidateFavoriteFolder"("workspaceId", "ownerId")`,
  `CREATE INDEX IF NOT EXISTS "CandidateFavoriteItem_candidateId_idx" ON "CandidateFavoriteItem"("candidateId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CandidateFavoriteItem_folderId_candidateId_key" ON "CandidateFavoriteItem"("folderId", "candidateId")`,
  `CREATE INDEX IF NOT EXISTS "CandidateFavoriteItem_folderId_idx" ON "CandidateFavoriteItem"("folderId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CandidatePreference_candidateId_dimension_key" ON "CandidatePreference"("candidateId", "dimension")`,
  `CREATE INDEX IF NOT EXISTS "CandidatePreference_candidateId_idx" ON "CandidatePreference"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "CandidatePreference_dimension_idx" ON "CandidatePreference"("dimension")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CandidateView_userId_candidateId_key" ON "CandidateView"("userId", "candidateId")`,
  `CREATE INDEX IF NOT EXISTS "CandidateView_userId_viewedAt_idx" ON "CandidateView"("userId", "viewedAt")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Channel_workspaceId_code_key" ON "Channel"("workspaceId", "code")`,
  `CREATE INDEX IF NOT EXISTS "Channel_workspaceId_status_order_idx" ON "Channel"("workspaceId", "status", "order")`,
  `CREATE INDEX IF NOT EXISTS "Client_maintainerId_idx" ON "Client"("maintainerId")`,
  `CREATE INDEX IF NOT EXISTS "Client_workspaceId_idx" ON "Client"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "ClientContact_clientId_idx" ON "ClientContact"("clientId")`,
  `CREATE INDEX IF NOT EXISTS "ClientContact_ownerId_idx" ON "ClientContact"("ownerId")`,
  `CREATE INDEX IF NOT EXISTS "ClientContactLog_clientId_contactedAt_idx" ON "ClientContactLog"("clientId", "contactedAt")`,
  `CREATE INDEX IF NOT EXISTS "ClientContactLog_workspaceId_contactedAt_idx" ON "ClientContactLog"("workspaceId", "contactedAt")`,
  `CREATE INDEX IF NOT EXISTS "ClientMember_clientId_idx" ON "ClientMember"("clientId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ClientMember_clientId_userId_key" ON "ClientMember"("clientId", "userId")`,
  `CREATE INDEX IF NOT EXISTS "ClientMember_userId_idx" ON "ClientMember"("userId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ClientView_userId_clientId_key" ON "ClientView"("userId", "clientId")`,
  `CREATE INDEX IF NOT EXISTS "ClientView_userId_viewedAt_idx" ON "ClientView"("userId", "viewedAt")`,
  `CREATE INDEX IF NOT EXISTS "Communication_calendarEventId_idx" ON "Communication"("calendarEventId")`,
  `CREATE INDEX IF NOT EXISTS "Communication_candidateId_idx" ON "Communication"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "Communication_occurredAt_idx" ON "Communication"("occurredAt")`,
  `CREATE INDEX IF NOT EXISTS "Communication_projectId_idx" ON "Communication"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "CompanySetting_workspaceId_idx" ON "CompanySetting"("workspaceId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CompanySetting_workspaceId_key" ON "CompanySetting"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "Contract_clientId_idx" ON "Contract"("clientId")`,
  `CREATE INDEX IF NOT EXISTS "Contract_projectId_idx" ON "Contract"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "Contract_workspaceId_idx" ON "Contract"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "CronExecution_jobId_idx" ON "CronExecution"("jobId")`,
  `CREATE INDEX IF NOT EXISTS "CronExecution_startedAt_idx" ON "CronExecution"("startedAt")`,
  `CREATE INDEX IF NOT EXISTS "CronExecution_status_idx" ON "CronExecution"("status")`,
  `CREATE INDEX IF NOT EXISTS "CronJob_enabled_idx" ON "CronJob"("enabled")`,
  `CREATE INDEX IF NOT EXISTS "CronJob_nextRunAt_idx" ON "CronJob"("nextRunAt")`,
  `CREATE INDEX IF NOT EXISTS "CronJob_userId_idx" ON "CronJob"("userId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CronJob_userId_key_key" ON "CronJob"("userId", "key")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Dictionary_category_code_key" ON "Dictionary"("category", "code")`,
  `CREATE INDEX IF NOT EXISTS "Dictionary_category_parentId_order_idx" ON "Dictionary"("category", "parentId", "order")`,
  `CREATE INDEX IF NOT EXISTS "Dictionary_category_status_idx" ON "Dictionary"("category", "status")`,
  `CREATE INDEX IF NOT EXISTS "Education_candidateId_order_idx" ON "Education"("candidateId", "order")`,
  `CREATE INDEX IF NOT EXISTS "EmailTemplate_usageCount_idx" ON "EmailTemplate"("usageCount")`,
  `CREATE INDEX IF NOT EXISTS "EmailTemplate_workspaceId_category_idx" ON "EmailTemplate"("workspaceId", "category")`,
  `CREATE INDEX IF NOT EXISTS "EmailTemplate_workspaceId_idx" ON "EmailTemplate"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "EmailTemplate_workspaceId_industry_idx" ON "EmailTemplate"("workspaceId", "industry")`,
  `CREATE INDEX IF NOT EXISTS "ErrorLog_feishuNotified_createdAt_idx" ON "ErrorLog"("feishuNotified", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "ErrorLog_fingerprint_lastSeenAt_idx" ON "ErrorLog"("fingerprint", "lastSeenAt")`,
  `CREATE INDEX IF NOT EXISTS "ErrorLog_level_createdAt_idx" ON "ErrorLog"("level", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "ErrorLog_resolved_createdAt_idx" ON "ErrorLog"("resolved", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "ErrorLog_source_createdAt_idx" ON "ErrorLog"("source", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "ErrorLog_userId_createdAt_idx" ON "ErrorLog"("userId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "ExtensionToken_expiresAt_idx" ON "ExtensionToken"("expiresAt")`,
  `CREATE INDEX IF NOT EXISTS "ExtensionToken_revokedAt_idx" ON "ExtensionToken"("revokedAt")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ExtensionToken_tokenHash_key" ON "ExtensionToken"("tokenHash")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_candidateId_idx" ON "FcgRecommendReport"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_createdAt_idx" ON "FcgRecommendReport"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_createdById_idx" ON "FcgRecommendReport"("createdById")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_offerProbability_idx" ON "FcgRecommendReport"("offerProbability")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_overallScore_idx" ON "FcgRecommendReport"("overallScore")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_profileMatch_idx" ON "FcgRecommendReport"("profileMatch")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_projectId_idx" ON "FcgRecommendReport"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "FcgRecommendReport_recommendation_idx" ON "FcgRecommendReport"("recommendation")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "FeishuIntegration_workspaceId_key" ON "FeishuIntegration"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "FeishuNotification_workspaceId_status_idx" ON "FeishuNotification"("workspaceId", "status")`,
  `CREATE INDEX IF NOT EXISTS "Interview_projectCandidateId_idx" ON "Interview"("projectCandidateId")`,
  `CREATE INDEX IF NOT EXISTS "Interview_scheduledAt_idx" ON "Interview"("scheduledAt")`,
  `CREATE INDEX IF NOT EXISTS "Interview_status_idx" ON "Interview"("status")`,
  `CREATE INDEX IF NOT EXISTS "InterviewEvaluation_candidateId_createdAt_idx" ON "InterviewEvaluation"("candidateId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "InterviewEvaluation_interviewId_idx" ON "InterviewEvaluation"("interviewId")`,
  `CREATE INDEX IF NOT EXISTS "InterviewEvaluation_projectId_idx" ON "InterviewEvaluation"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "InterviewScore_candidateId_idx" ON "InterviewScore"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "Invoice_clientId_idx" ON "Invoice"("clientId")`,
  `CREATE INDEX IF NOT EXISTS "Invoice_status_idx" ON "Invoice"("status")`,
  `CREATE INDEX IF NOT EXISTS "Invoice_workspaceId_idx" ON "Invoice"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "InvoiceAllocation_invoiceId_idx" ON "InvoiceAllocation"("invoiceId")`,
  `CREATE INDEX IF NOT EXISTS "InvoiceOffer_invoiceId_idx" ON "InvoiceOffer"("invoiceId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceOffer_invoiceId_offerId_key" ON "InvoiceOffer"("invoiceId", "offerId")`,
  `CREATE INDEX IF NOT EXISTS "InvoiceOffer_offerId_idx" ON "InvoiceOffer"("offerId")`,
  `CREATE INDEX IF NOT EXISTS "InvoicePayment_invoiceId_idx" ON "InvoicePayment"("invoiceId")`,
  `CREATE INDEX IF NOT EXISTS "InvoiceRefund_invoiceId_idx" ON "InvoiceRefund"("invoiceId")`,
  `CREATE INDEX IF NOT EXISTS "JobApplication_createdAt_idx" ON "JobApplication"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "JobApplication_shareId_idx" ON "JobApplication"("shareId")`,
  `CREATE INDEX IF NOT EXISTS "JobShare_createdById_idx" ON "JobShare"("createdById")`,
  `CREATE INDEX IF NOT EXISTS "JobShare_projectId_idx" ON "JobShare"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "JobShare_shareToken_idx" ON "JobShare"("shareToken")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "JobShare_shareToken_key" ON "JobShare"("shareToken")`,
  `CREATE INDEX IF NOT EXISTS "KnowledgeEntry_createdById_idx" ON "KnowledgeEntry"("createdById")`,
  `CREATE INDEX IF NOT EXISTS "KnowledgeEntry_workspaceId_category_idx" ON "KnowledgeEntry"("workspaceId", "category")`,
  `CREATE INDEX IF NOT EXISTS "KnowledgeEntry_workspaceId_createdAt_idx" ON "KnowledgeEntry"("workspaceId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "KnowledgeEntry_workspaceId_deletedAt_idx" ON "KnowledgeEntry"("workspaceId", "deletedAt")`,
  `CREATE INDEX IF NOT EXISTS "KnowledgeVersion_changedById_idx" ON "KnowledgeVersion"("changedById")`,
  `CREATE INDEX IF NOT EXISTS "KnowledgeVersion_entryId_version_idx" ON "KnowledgeVersion"("entryId", "version")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeVersion_entryId_version_key" ON "KnowledgeVersion"("entryId", "version")`,
  `CREATE INDEX IF NOT EXISTS "LLMKey_modelId_idx" ON "LLMKey"("modelId")`,
  `CREATE INDEX IF NOT EXISTS "LLMKey_modelId_isActive_isDead_idx" ON "LLMKey"("modelId", "isActive", "isDead")`,
  `CREATE INDEX IF NOT EXISTS "LLMKey_priority_idx" ON "LLMKey"("priority")`,
  `CREATE INDEX IF NOT EXISTS "LLMKey_role_idx" ON "LLMKey"("role")`,
  `CREATE INDEX IF NOT EXISTS "LLMModel_providerId_idx" ON "LLMModel"("providerId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "LLMModel_providerId_name_key" ON "LLMModel"("providerId", "name")`,
  `CREATE INDEX IF NOT EXISTS "LLMProvider_name_idx" ON "LLMProvider"("name")`,
  `CREATE INDEX IF NOT EXISTS "LLMProvider_workspaceId_idx" ON "LLMProvider"("workspaceId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "LLMProvider_workspaceId_name_key" ON "LLMProvider"("workspaceId", "name")`,
  `CREATE INDEX IF NOT EXISTS "LLMUsage_caller_createdAt_idx" ON "LLMUsage"("caller", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "LLMUsage_keyId_createdAt_idx" ON "LLMUsage"("keyId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "LLMUsage_modelName_createdAt_idx" ON "LLMUsage"("modelName", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "LLMUsageLog_createdAt_idx" ON "LLMUsageLog"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "LLMUsageLog_keyId_createdAt_idx" ON "LLMUsageLog"("keyId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "MCPSession_lastActiveAt_idx" ON "MCPSession"("lastActiveAt")`,
  `CREATE INDEX IF NOT EXISTS "MCPSession_sessionId_idx" ON "MCPSession"("sessionId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "MCPSession_sessionId_key" ON "MCPSession"("sessionId")`,
  `CREATE INDEX IF NOT EXISTS "MCPSession_userId_idx" ON "MCPSession"("userId")`,
  `CREATE INDEX IF NOT EXISTS "MCPTransport_sessionId_idx" ON "MCPTransport"("sessionId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "MCPTransport_sessionId_key" ON "MCPTransport"("sessionId")`,
  `CREATE INDEX IF NOT EXISTS "MCPTransport_status_idx" ON "MCPTransport"("status")`,
  `CREATE INDEX IF NOT EXISTS "MappingCompany_projectId_idx" ON "MappingCompany"("projectId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "MappingCompany_projectId_name_key" ON "MappingCompany"("projectId", "name")`,
  `CREATE INDEX IF NOT EXISTS "MappingTarget_candidateId_idx" ON "MappingTarget"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "MappingTarget_companyId_idx" ON "MappingTarget"("companyId")`,
  `CREATE INDEX IF NOT EXISTS "MappingTarget_status_idx" ON "MappingTarget"("status")`,
  `CREATE INDEX IF NOT EXISTS "Offer_candidateId_idx" ON "Offer"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "Offer_clientId_idx" ON "Offer"("clientId")`,
  `CREATE INDEX IF NOT EXISTS "Offer_createdById_idx" ON "Offer"("createdById")`,
  `CREATE INDEX IF NOT EXISTS "Offer_projectId_idx" ON "Offer"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "Offer_status_idx" ON "Offer"("status")`,
  `CREATE INDEX IF NOT EXISTS "Offer_workspaceId_idx" ON "Offer"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "Okr_period_idx" ON "Okr"("period")`,
  `CREATE INDEX IF NOT EXISTS "Okr_userId_idx" ON "Okr"("userId")`,
  `CREATE INDEX IF NOT EXISTS "Okr_workspaceId_idx" ON "Okr"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "PasswordResetToken_expiresAt_idx" ON "PasswordResetToken"("expiresAt")`,
  `CREATE INDEX IF NOT EXISTS "PasswordResetToken_phone_status_idx" ON "PasswordResetToken"("phone", "status")`,
  `CREATE INDEX IF NOT EXISTS "Project_mainConsultantId_idx" ON "Project"("mainConsultantId")`,
  `CREATE INDEX IF NOT EXISTS "Project_reviewStatus_idx" ON "Project"("reviewStatus")`,
  `CREATE INDEX IF NOT EXISTS "Project_stage_idx" ON "Project"("stage")`,
  `CREATE INDEX IF NOT EXISTS "Project_workspaceId_idx" ON "Project"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "ProjectCandidate_outcome_idx" ON "ProjectCandidate"("outcome")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ProjectCandidate_projectId_candidateId_key" ON "ProjectCandidate"("projectId", "candidateId")`,
  `CREATE INDEX IF NOT EXISTS "ProjectCandidate_projectId_idx" ON "ProjectCandidate"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "ProjectCandidateStageEvent_byUserId_at_idx" ON "ProjectCandidateStageEvent"("byUserId", "at")`,
  `CREATE INDEX IF NOT EXISTS "ProjectCandidateStageEvent_projectCandidateId_at_idx" ON "ProjectCandidateStageEvent"("projectCandidateId", "at")`,
  `CREATE INDEX IF NOT EXISTS "ProjectExperience_candidateId_order_idx" ON "ProjectExperience"("candidateId", "order")`,
  `CREATE INDEX IF NOT EXISTS "ProjectMember_projectId_idx" ON "ProjectMember"("projectId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ProjectMember_projectId_userId_key" ON "ProjectMember"("projectId", "userId")`,
  `CREATE INDEX IF NOT EXISTS "ProjectMember_userId_idx" ON "ProjectMember"("userId")`,
  `CREATE INDEX IF NOT EXISTS "Recommendation_candidateId_idx" ON "Recommendation"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "Recommendation_projectId_idx" ON "Recommendation"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "Recommendation_reviewStatus_idx" ON "Recommendation"("reviewStatus")`,
  `CREATE INDEX IF NOT EXISTS "Recommendation_status_sentAt_idx" ON "Recommendation"("status", "sentAt")`,
  `CREATE INDEX IF NOT EXISTS "Recommendation_workspaceId_sentAt_idx" ON "Recommendation"("workspaceId", "sentAt")`,
  `CREATE INDEX IF NOT EXISTS "RecommendationFeedback_recommendationId_idx" ON "RecommendationFeedback"("recommendationId")`,
  `CREATE INDEX IF NOT EXISTS "RecommendationFeedback_rejectReason_idx" ON "RecommendationFeedback"("rejectReason")`,
  `CREATE INDEX IF NOT EXISTS "RecommendationFeedback_result_idx" ON "RecommendationFeedback"("result")`,
  `CREATE INDEX IF NOT EXISTS "Reminder_assigneeId_idx" ON "Reminder"("assigneeId")`,
  `CREATE INDEX IF NOT EXISTS "Reminder_ownerId_idx" ON "Reminder"("ownerId")`,
  `CREATE INDEX IF NOT EXISTS "Reminder_workspaceId_remindAt_idx" ON "Reminder"("workspaceId", "remindAt")`,
  `CREATE INDEX IF NOT EXISTS "Report_candidateId_idx" ON "Report"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "Report_projectId_idx" ON "Report"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "Report_type_idx" ON "Report"("type")`,
  `CREATE INDEX IF NOT EXISTS "ReportTemplate_ownerId_idx" ON "ReportTemplate"("ownerId")`,
  `CREATE INDEX IF NOT EXISTS "ReportTemplate_status_idx" ON "ReportTemplate"("status")`,
  `CREATE INDEX IF NOT EXISTS "ReportTemplate_workspaceId_idx" ON "ReportTemplate"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "SessionEvent_agentName_createdAt_idx" ON "SessionEvent"("agentName", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "SessionEvent_createdAt_idx" ON "SessionEvent"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "SessionEvent_traceId_idx" ON "SessionEvent"("traceId")`,
  `CREATE INDEX IF NOT EXISTS "StageAdviceLog_candidateId_idx" ON "StageAdviceLog"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "StageAdviceLog_createdAt_idx" ON "StageAdviceLog"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "StageAdviceLog_hrDecisionReasonCode_idx" ON "StageAdviceLog"("hrDecisionReasonCode")`,
  `CREATE INDEX IF NOT EXISTS "StageAdviceLog_hrDecision_idx" ON "StageAdviceLog"("hrDecision")`,
  `CREATE INDEX IF NOT EXISTS "StageAdviceLog_projectCandidateId_idx" ON "StageAdviceLog"("projectCandidateId")`,
  `CREATE INDEX IF NOT EXISTS "TalentProfilePreset_category_idx" ON "TalentProfilePreset"("category")`,
  `CREATE INDEX IF NOT EXISTS "TalentProfilePreset_workspaceId_idx" ON "TalentProfilePreset"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "Task_assigneeId_idx" ON "Task"("assigneeId")`,
  `CREATE INDEX IF NOT EXISTS "Task_candidateId_idx" ON "Task"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "Task_dueDate_idx" ON "Task"("dueDate")`,
  `CREATE INDEX IF NOT EXISTS "Task_externalUid_idx" ON "Task"("externalUid")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "Task_externalUid_key" ON "Task"("externalUid")`,
  `CREATE INDEX IF NOT EXISTS "Task_ownerId_idx" ON "Task"("ownerId")`,
  `CREATE INDEX IF NOT EXISTS "Task_status_idx" ON "Task"("status")`,
  `CREATE INDEX IF NOT EXISTS "Task_workspaceId_idx" ON "Task"("workspaceId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "TaskWatch_taskId_userId_key" ON "TaskWatch"("taskId", "userId")`,
  `CREATE INDEX IF NOT EXISTS "TaskWatch_userId_idx" ON "TaskWatch"("userId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "User_feishuUserId_key" ON "User"("feishuUserId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "User_openId_key" ON "User"("openId")`,
  `CREATE INDEX IF NOT EXISTS "User_phone_idx" ON "User"("phone")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "User_phone_key" ON "User"("phone")`,
  `CREATE INDEX IF NOT EXISTS "User_role_idx" ON "User"("role")`,
  `CREATE INDEX IF NOT EXISTS "User_workspaceId_idx" ON "User"("workspaceId")`,
  `CREATE INDEX IF NOT EXISTS "UserPreference_thinkingMode_idx" ON "UserPreference"("thinkingMode")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "UserPreference_userId_key" ON "UserPreference"("userId")`,
  `CREATE INDEX IF NOT EXISTS "UserRole_userId_idx" ON "UserRole"("userId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "UserRole_userId_role_key" ON "UserRole"("userId", "role")`,
  `CREATE INDEX IF NOT EXISTS "WorkExperience_candidateId_order_idx" ON "WorkExperience"("candidateId", "order")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouChatMessage_createdAt_idx" ON "XiaoyouChatMessage"("createdAt")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouChatMessage_sessionKey_createdAt_idx" ON "XiaoyouChatMessage"("sessionKey", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouChatMessage_source_idx" ON "XiaoyouChatMessage"("source")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouChatMessage_userId_createdAt_idx" ON "XiaoyouChatMessage"("userId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouNote_candidateId_idx" ON "XiaoyouNote"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouNote_deletedAt_idx" ON "XiaoyouNote"("deletedAt")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouNote_pinned_idx" ON "XiaoyouNote"("pinned")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouNote_projectId_idx" ON "XiaoyouNote"("projectId")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouNote_workspaceId_category_idx" ON "XiaoyouNote"("workspaceId", "category")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouNote_workspaceId_createdAt_idx" ON "XiaoyouNote"("workspaceId", "createdAt")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouNote_workspaceId_userId_idx" ON "XiaoyouNote"("workspaceId", "userId")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouSession_candidateId_idx" ON "XiaoyouSession"("candidateId")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouSession_userId_archived_idx" ON "XiaoyouSession"("userId", "archived")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouSession_workspaceId_archived_updatedAt_idx" ON "XiaoyouSession"("workspaceId", "archived", "updatedAt")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouSession_workspaceId_userId_updatedAt_idx" ON "XiaoyouSession"("workspaceId", "userId", "updatedAt")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouSessionEvent_sessionId_idx" ON "XiaoyouSessionEvent"("sessionId")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouSessionEvent_sessionId_pinned_idx" ON "XiaoyouSessionEvent"("sessionId", "pinned")`,
  `CREATE INDEX IF NOT EXISTS "XiaoyouSessionEvent_type_idx" ON "XiaoyouSessionEvent"("type")`,
];


console.log(`[init-db] DB path: ${DB_PATH}`);
console.log(`[init-db] Creating ${TABLES.length} tables...`);
for (const sql of TABLES) db.exec(sql);

// =========================================================
// Idempotent ALTER TABLE (v0.7.5.4+)
// 解决问题: v0.7.5.3 部署后,容器 entrypoint 检测 DB 已存在就跳过 CREATE TABLE,
//   但 CREATE TABLE IF NOT EXISTS 对已存在的表不重跑 → 新加的列(currentSalary)缺失
// 修法: 检测列存在性,缺则 ADD COLUMN(纯加列,不删不重命名,数据安全)
// 以后 v0.7.6+ 加新列,只改 TABLES_TO_ALTER 即可,不用写 migration 脚本
// =========================================================
const TABLES_TO_ALTER = {
  'Candidate': [
    'currentSalary REAL',         // v0.7.5: Offer 决策用 (万)
    // v0.7.7.7: 批量去重策略 3 (新旧并存) 关联
    'rawResumeHistory TEXT',                  // JSON 数组, 存每次重复导入的旧版本 rawText
    'mergedFromCandidateId TEXT',             // 指向被合并的旧 candidate (新版本是从旧版本"重复导入"产生的)
    'dedupedAt DATETIME',                     // 最后一次检测为重复的时间
    // v0.7.28: OA 字段对齐 (路线 A) - 候选人状态机 + 标签 + 收藏夹
    'tags TEXT',                                              // JSON 数组, 例: ["985","BAT","稳定性强"]
    'status TEXT NOT NULL DEFAULT "active"',                  // 状态机 default 'active' 让老数据归类"在库" (prisma 4 NOT NULL 必带 DEFAULT)
    'favorite INTEGER NOT NULL DEFAULT 0',                    // 收藏夹 (1=收藏, 0=未收藏), SQLite Boolean 存 INTEGER
    // v0.7.31: 画像匹配卡 toggle 开关 (候选人级偏好, 默认 false, 维护者 13:30 决策)
    'autoRegenerateOnJoin INTEGER NOT NULL DEFAULT 0',        // 0=false (用现有画像), 1=true (加入项目时 AI 重画像)
    // v0.7.32: 公共人才库 (内部人才市场, 维护者 18:30 B 路线决策)
    'originalOwnerId TEXT',                                   // 第一次被认领时记录原始 owner, 后续二次认领保留原始 owner (认领历史追溯)
  ],
  'Project': [
    'lastSyncedAt DATETIME',      // v0.7.6: 飞书做深 (D1 #9) 同步时间
    'mainConsultantId TEXT',      // v0.7.9: 主项目顾问 (项目修改权限之一)
    // v0.7.28: OA 字段对齐 (路线 A) - 14 核心字段
    'clientContact TEXT',                                      // 客户方联系人 (OA「客户联系人」)
    'priority TEXT NOT NULL DEFAULT "P1"',                     // 优先级 (P0/P1/P2), default 'P1'
    'industry TEXT',                                          // 项目行业 (跟 Client.industry 区分, 项目可指定子行业)
    'jobFunction TEXT',                                       // 职能 (OA 47 字段, 改名避免 prisma function 关键字)
    'city TEXT',                                              // 项目工作城市
    'address TEXT',                                           // 项目工作地址
    'feeRate REAL',                                           // 项目报价费率 (%, 跟 feePercent 合同抽成区分)
    'guaranteeMonths INTEGER',                                // 保期 (月, 候选人入职后保期)
    'exclusivity INTEGER NOT NULL DEFAULT 0',                  // 是否独家 (0/1)
    'companySize TEXT',                                       // 客户公司规模
    'urgentReason TEXT',                                      // 紧急原因 (priority=P0 时必填)
    'salaryMin REAL',                                         // 薪资范围最小 (万)
    'salaryMax REAL',                                         // 薪资范围最大 (万)
    'highlight TEXT',                                         // 项目亮点 (markdown, OA「亮点」字段)
  ],
  'ProjectCandidate': [
    // v0.7.31: 移到了 Candidate.autoRegenerateOnJoin (候选人级偏好, 不在 ProjectCandidate)
    // v0.8.17: 加 2 字段 (TODO v0.7.31.1 收尾 — 画像重新生成时间 + snapshot)
    'profileRegeneratedAt DATETIME',
    'profileData TEXT',
  ],
  'AuditLog': [
    // v0.7.33: 新加 method/path/statusCode/durationMs/errorMsg/oldValue/newValue/resourceType
    // 老 db 已有 workspaceId/resource/metadata/ip 字段 (v0.7.0 D1 #10),新字段加缺则补
    'method TEXT',
    'path TEXT',
    'resourceType TEXT',
    'resourceId TEXT',
    'oldValue TEXT',
    'newValue TEXT',
    'statusCode INTEGER',
    'ipAddress TEXT',
    'durationMs INTEGER',
    'errorMsg TEXT',
  ],
  // v0.7.31: CandidateAttachment 是新表, TABLES_TO_ALTER 不需要 (CREATE TABLE IF NOT EXISTS 已处理)
  // 但老 db 可能需要单独 migrate (CREATE INDEX IF NOT EXISTS 也是 idempotent)
  'Client': [
    'source TEXT NOT NULL DEFAULT "unknown"',   // v0.7.9: 客户来源 (维护者 14:46 决策: 必填)
    'maintainerId TEXT',                        // v0.7.9: 客户维护人 (4 页面鉴权: 推荐/合同/发票/报表)
    // v0.7.28: OA 字段对齐 (路线 A) - 客户财务字段 (从 OA 发票页/新增公司页提炼)
    'invoiceTitle TEXT',                                     // 发票抬头 (OA 发票页 19 字段之一)
    'address TEXT',                                          // 客户公司地址 (OA 新增公司页 11 字段之一)
    // v0.7.30: Client 6 财务字段 (接 Invoice 自动化前置)
    'bankName TEXT',                                         // 开户行
    'bankAccount TEXT',                                      // 开户账号
    'taxId TEXT',                                            // 税号 (统一社会信用代码)
    'financePhone TEXT',                                     // 财务联系电话
    'website TEXT',                                          // 公司网址
    'financeEmail TEXT',                                     // 财务邮箱
  ],
  'User': [
    // v0.7.7.5: 账号密码登录 (手机号 + scrypt 哈希 + 强制改密)
    'phone TEXT',                                          // 11 位手机号
    'passwordHash TEXT',                                   // scrypt 哈希 ($scrypt$<saltHex>$<hashHex>)
    'mustChangePassword INTEGER NOT NULL DEFAULT 0',       // 首次登录或重置后强制改密
    'lastPasswordChangeAt DATETIME',                       // 密码修改时间 (审计/到期)
    // v0.7.8: 上下级关系 (OKR 上级能编辑下级)
    'managerId TEXT',                                      // 上级 User.id (NULL = 无上级)
    // v0.7.8: 用户职位 + 头像缩写 (prisma 已有 initials 字段, 之前 CREATE TABLE 段漏)
    'title TEXT',                                          // 项目总监 / 系统管理员 等
    'initials TEXT',                                       // 头像缩写 (例: "孙")
    // v0.7.57: 飞书 open_id 反向通道 (HR 在飞书给小有发消息 → 找 userId)
    // 跟 feishuUserId 同义, 单独存便于 v0.7.57 Admin bind 流程
    'openId TEXT',                                         // 飞书 open_id, 反向通道专用
    // v0.8.13: User 加 status 字段 (active/disabled/locked)
    'status TEXT NOT NULL DEFAULT "active"',
  ],
  // 未来扩展在这里加,例:
  // 'LLMKey': ['lastErrorCode TEXT'],
  // v0.7.5x.1: 智能 stage 推进建议日志加 reject reason 埋点 (给老 db 补 2 列)
  'StageAdviceLog': [
    'hrDecisionReasonCode TEXT',  // 拒绝原因分类: candidate_not_ready / mismatch_skill / location_issue / comp_mismatch / client_changed / candidate_declined / other
    'hrDecisionReason TEXT',      // 拒绝具体原因 (≤200 字)
  ],
  // v0.8.12 D1 #9 v1.1: Communication 飞书日历同步 3 字段 (面试/入职事件 ID 存这里)
  'Communication': [
    'calendarEventId TEXT',                 // 飞书日历事件 ID (create 后存, delete/update 用)
    'calendarSyncedAt DATETIME',           // 同步时间
    'calendarSyncStatus TEXT',             // "pending" | "synced" | "failed" | "scope_missing"
  ],
  // v0.8.8: 本地化 6 字段 (从 TABLES 数组挪到字典, 走 idempotent ALTER)
  'CompanySetting': [
    'defaultLanguage TEXT NOT NULL DEFAULT "zh-CN"',
    'weekStart TEXT NOT NULL DEFAULT "monday"',
    'dateFormat TEXT NOT NULL DEFAULT "YYYY/MM/DD"',
    'resumeDateFormatEn TEXT NOT NULL DEFAULT "Jan 2024"',
    'timeFormat TEXT NOT NULL DEFAULT "24h"',
    'fiscalYearStartMonth INTEGER NOT NULL DEFAULT 1',
    // v0.8.9: 主题 4 字段
    'themeNavBgColor TEXT NOT NULL DEFAULT "#4f46e5"',
    'themeSidebarBgColor TEXT NOT NULL DEFAULT "#ffffff"',
    'themeDarkLogo TEXT',
    'themeAllowUserCustom INTEGER NOT NULL DEFAULT 1',
    // v0.8.14: 日历 3 字段
    'calendarDefaultView TEXT NOT NULL DEFAULT "week"',
    'calendarTaskReminder INTEGER NOT NULL DEFAULT 15',
    'calendarTaskShare TEXT NOT NULL DEFAULT "private"',
  ],
};

let alterCount = 0;
for (const [table, columns] of Object.entries(TABLES_TO_ALTER)) {
  // 防御: 表不存在时跳过(不抛错,只在 console 警告)
  const tableExists = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name=?`
  ).get(table);
  if (!tableExists) {
    console.log(`[init-db] ⚠️  ALTER ${table}: 表不存在,跳过(等下次 CREATE TABLE 后再补)`);
    continue;
  }
  for (const col of columns) {
    const colName = col.split(/\s+/)[0];
    const exists = db.prepare(`PRAGMA table_info("${table}")`)
      .all().some(c => c.name === colName);
    if (!exists) {
      console.log(`[init-db] ALTER TABLE "${table}" ADD COLUMN ${col}`);
      db.exec(`ALTER TABLE "${table}" ADD COLUMN ${col}`);
      alterCount++;
    }
    // 已存在则幂等跳过(不打印,保持日志干净)
  }
}
if (alterCount > 0) {
  console.log(`[init-db] ✅ ALTER TABLE: 新增 ${alterCount} 列`);
} else {
  console.log(`[init-db] ALTER TABLE: 全部列已存在(idempotent 无变化)`);
}

// v0.7.33: 在 ALTER 加列后再建 AuditLog 新索引 (否则老 db 没 resourceType 列会失败)

console.log(`[init-db] Creating ${INDEXES.length} indexes...`);
for (const sql of INDEXES) db.exec(sql);

// v0.7.7.5: phone 索引 (登录查 phone 走索引)
// v0.7.8: managerId 索引 (上级查下级 OKR 走索引)
// v0.7.57: openId 唯一索引 (飞书反向通道 sessionKey 跨平台查 user, 跟 prisma schema @unique 同步)
// 用 partial index 让 NULL 不参与 unique 约束 (SQLite 默认 NULL 互不冲突, 但显式更稳)

// =========================================================
// Seed 默认数据(workspace + user + 9 preset + 1 demo project)
// =========================================================

const wsId = 'ws-default-001';
const userId = 'user-default-001';

db.prepare(`INSERT OR IGNORE INTO "Workspace" ("id","name") VALUES (?,?)`)
  .run(wsId, 'AI Hunter 默认工作区');
db.prepare(`INSERT OR IGNORE INTO "User" ("id","email","name","role","workspaceId") VALUES (?,?,?,?,?)`)
  .run(userId, 'admin@example.com', '管理员', 'admin', wsId);

// v0.7.7.5: 给 user-default-001 设默认手机号 + 初始密码 (scrypt 哈希, Sun123456)
// mustChangePassword=true, 首次登录后强制改密
// v0.7.7.8 修: 严格只 INSERT 不 UPDATE, 防止 ALTER 段把维护者已改的 phone/password 覆盖回默认
// 默认账号使用示例手机号 + 强密码, 首次登录强制改密
//   - 新 DB: seed = 13900000001 / H2fcgzix
//   - 老 DB (phone 已设): 完全不动 (idempotent, 维护者改过的不会被覆盖)
import { scryptSync, randomBytes } from 'crypto';
function hashPassword(plain) {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, 64);
  return `$scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
// ⚠️ 2026-12-13 (开源适配): 原来默认密码是**写死在源码里**的固定值 ——
//    开源后任何人都能 clone 下来、用这个密码登录别人新部署的实例。
//    现在: 优先读 INIT_ADMIN_PASSWORD; 没配就**每次随机生成**并打印出来。
const defaultPwd = process.env.INIT_ADMIN_PASSWORD || randomBytes(9).toString('base64url');
const defaultPhone = process.env.INIT_ADMIN_PHONE || '13900000001';
const defaultPwdHash = hashPassword(defaultPwd);
// 只在 user 完全不存在时 INSERT (phone+password+mustChangePassword 一次性带进去)
// 如果 user 已存在, 一律不动 (不管 phone/passwordHash 是什么, ALTER 段加列不改)
const existingUserFull = db.prepare(`SELECT "id", "phone", "passwordHash" FROM "User" WHERE "id"=?`).get(userId);
if (!existingUserFull) {
  // 全新 DB: 走带密码的 INSERT
  db.prepare(`INSERT INTO "User" ("id","email","name","role","workspaceId","phone","passwordHash","mustChangePassword") VALUES (?,?,?,?,?,?,?,1)`)
    .run(userId, 'admin@example.com', '管理员', 'admin', wsId, defaultPhone, defaultPwdHash);
  console.log(`[init-db] ✅ Created default user: phone=${defaultPhone}, password=${defaultPwd}, mustChangePassword=true`);
  console.log(`[init-db]    ⚠️ 首次登录会强制改密, 请登录后立即修改`);
} else if (!existingUserFull.phone) {
  // 老 user 存在但 phone 为 NULL (v0.7.7.5 之前部署的 DB, 后加 phone 列)
  // 设默认 phone + 默认密码 (一次性)
  db.prepare(`UPDATE "User" SET "phone"=?, "passwordHash"=?, "mustChangePassword"=1 WHERE "id"=?`)
    .run(defaultPhone, defaultPwdHash, userId);
  console.log(`[init-db] ✅ Backfilled default user phone/password (phone was NULL)`);
  // ⚠️ 密码可能是**随机生成**的 (没配 INIT_ADMIN_PASSWORD 时), 必须打印出来 ——
  //    不打印的话用户根本登录不了 (2026-12-13 验收踩到)
  console.log(`[init-db]    手机号:   ${defaultPhone}`);
  console.log(`[init-db]    初始密码: ${defaultPwd}`);
  console.log(`[init-db]    ⚠️ 首次登录会强制改密, 请登录后立即修改`);
} else {
  // user 存在 + phone 已设 (维护者已改过): 完全不动
  console.log(`[init-db] default user 已存在且 phone=${existingUserFull.phone} 设好, 跳过 password/phone 改写 (idempotent)`);
}

console.log(`[init-db] Seeded 1 workspace + 1 admin user`);
// ⚠️ 这里**不能**无条件打印密码 —— 用户已存在时密码是"当初那次的", 不是现在这个
//    defaultPwd (每次运行都重新随机生成)。照着这行提示输, 一定登不进去。
//    密码只在**真正写入**的两个分支里打印 (见上)。

// 9 个 TalentProfilePreset
const PRESETS = [
  { name: '架构师 P7', category: 'tech',
    desc: '10 年以上后端,带过 10+ 人团队,主导过大型分布式系统',
    raw: '希望候选人有 10 年以上后端架构经验,有大型分布式系统设计经验,带过 10 人以上团队,有大厂背景',
    profile: '{"experience_years":10,"tech_stack":["Java/Go","分布式","微服务"],"management":{"min_team_size":10},"company_tier":["大厂"]}' },
  { name: '后端 P6', category: 'tech',
    desc: '5-8 年后端,熟悉微服务/数据库,有高并发经验',
    raw: '5-8 年后端开发经验,熟悉至少一种主流语言(Java/Go/Python),有微服务架构和数据库设计经验,处理过高并发场景',
    profile: '{"experience_years":5,"tech_stack":["Java/Go/Python","微服务","MySQL/PG"],"concurrency":"high"}' },
  { name: '前端 P5', category: 'tech',
    desc: '3-5 年前端,熟悉 React/Vue,工程化经验',
    raw: '3-5 年前端开发,精通 React 或 Vue,熟悉工程化(webpack/vite/性能优化)',
    profile: '{"experience_years":3,"tech_stack":["React/Vue","webpack/vite"],"specialties":["performance","engineering"]}' },
  { name: '高级产品经理', category: 'product',
    desc: '5+ 年产品经验,有完整产品生命周期,带过产品团队',
    raw: '5 年以上互联网产品经理经验,负责过至少一款完整产品从 0 到 1 和 1 到 10 的过程,有团队管理经验,强业务 sense',
    profile: '{"experience_years":5,"lifecycle":["0to1","1to10"],"management":true,"business_sense":"strong"}' },
  { name: 'UI/UX 设计师', category: 'design',
    desc: '3+ 年 UI/UX,有完整项目案例,熟悉设计系统',
    raw: '3 年以上 UI/UX 设计经验,有完整 App/Web 项目案例,熟悉 Figma/Sketch,有设计系统搭建经验优先',
    profile: '{"experience_years":3,"tools":["Figma","Sketch"],"specialties":["design_system"]}' },
  { name: 'BD 销售', category: 'bd',
    desc: '3+ 年 B2B 销售,有客户资源,强商务谈判能力',
    raw: '3 年以上 B2B 销售经验,有客户资源积累,强商务谈判和客户关系维护能力,有行业大客户经验优先',
    profile: '{"experience_years":3,"type":"B2B","skills":["negotiation","relationship"]}' },
  { name: '校招通用', category: 'fresh',
    desc: '应届毕业生,计算机/相关理工科,基础知识扎实',
    raw: '2026/2027 届应届毕业生,计算机或相关理工科专业,基础知识扎实(数据结构/算法/操作系统/网络),有实习经验优先',
    profile: '{"graduation_year":[2026,2027],"majors":["CS","EE","math"],"fundamentals":["DSA","OS","network"]}' },
  { name: '管培生', category: 'fresh',
    desc: '名校硕士,综合素质高,快速学习能力强',
    raw: '985/211 硕士及以上,综合素质高,沟通表达优秀,有学生会/社团/竞赛经历优先',
    profile: '{"education":"985_master_plus","soft_skills":["communication","leadership"]}' },
  { name: '运营经理', category: 'operations',
    desc: '5+ 年互联网运营,有用户增长/活动运营经验',
    raw: '5 年以上互联网运营经验,负责过用户增长/活动运营/内容运营至少一个方向,有团队管理经验',
    profile: '{"experience_years":5,"specialties":["growth","activity","content"],"management":true}' },
];

const upsertPreset = db.prepare(`
  INSERT OR REPLACE INTO "TalentProfilePreset"
    ("id","name","category","description","rawText","profile","isBuiltIn","workspaceId","createdById","createdAt","updatedAt")
  VALUES (?,?,?,?,?,?,1,NULL,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
`);
for (let i = 0; i < PRESETS.length; i++) {
  const p = PRESETS[i];
  upsertPreset.run(
    `preset-builtin-${String(i + 1).padStart(2, '0')}`,
    p.name, p.category, p.desc, p.raw, p.profile
  );
}
console.log(`[init-db] Seeded ${PRESETS.length} TalentProfilePreset`);

// v0.7.8: seed 4 user (advisor/leader/boss/admin 4 角色张伟) + 上下级关系
// v0.7.9: 加 u-10 finance 角色 (维护者 14:46 决策: 张伟一人 5 角色)
// 跟 src/lib/data.ts TEAM_MEMBERS 1:1 映射 (id 相同 u-1/u-7/u-8/u-9/u-10)
const teamSeed = [
  { id: 'u-1', email: 'demo@example.com',  name: '张顾问', role: 'advisor', title: '高级顾问', avatar: '#1e3a8a', initials: '张', managerId: 'u-7' },
  { id: 'u-7', email: 'leader@example.com', name: '李组长', role: 'leader',  title: '团队负责人', avatar: '#b45309', initials: '李', managerId: 'u-8' },
  { id: 'u-8', email: 'boss@example.com',   name: '王老板', role: 'boss',    title: '总经理', avatar: '#374151', initials: '王', managerId: null },
  { id: 'u-9', email: 'admin@example.com',  name: '赵管理', role: 'admin',   title: '系统管理员', avatar: '#15803d', initials: '赵', managerId: null },
  // v0.7.9: 新增 finance 角色 (财务/出纳, 走发票审批)
  { id: 'u-10', email: 'finance@example.com', name: '周财务', role: 'finance', title: '财务总监', avatar: '#9333ea', initials: '周', managerId: null },
];
const upsertTeam = db.prepare(`
  INSERT OR IGNORE INTO "User" ("id","email","name","role","title","avatar","initials","workspaceId","managerId","createdAt","updatedAt")
  VALUES (?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
`);
// 2026-12-28: 规范 schema 的 User.managerId 有自引用外键 (User_managerId_fkey),
// 先插 managerId=null 再回填, 避免 u-1 的上级 u-7 尚未插入时 FK 报错。
const setManager = db.prepare(`UPDATE "User" SET "managerId"=? WHERE "id"=?`);
for (const u of teamSeed) {
  upsertTeam.run(u.id, u.email, u.name, u.role, u.title, u.avatar, u.initials, wsId, null);
}
for (const u of teamSeed) {
  if (u.managerId) setManager.run(u.managerId, u.id);
}
console.log(`[init-db] Seeded ${teamSeed.length} team members (u-1/u-7/u-8/u-9/u-10 finance) with manager relations`);

// v0.8.10: seed 19 个内置招聘渠道 (参考同类 ATS /settings/channel)
// workspaceId = null 表示全局内置, admin/boss 只能改 status, 不能改名/删
const channelSeed = [
  { code: "bosszhipin",   nameZh: "Boss直聘",          nameEn: "Boss Zhipin",         order: 100 },
  { code: "liepin",        nameZh: "猎聘",              nameEn: "Liepin",              order: 110 },
  { code: "linkedin",      nameZh: "领英",              nameEn: "LinkedIn",            order: 120 },
  { code: "maimai",        nameZh: "脉脉",              nameEn: "Maimai",              order: 130 },
  { code: "lagou",         nameZh: "拉勾",              nameEn: "Lagou",               order: 140 },
  { code: "51job",         nameZh: "前程无忧",          nameEn: "51Job",               order: 150 },
  { code: "zhaopin",       nameZh: "智联招聘",          nameEn: "Zhaopin",             order: 160 },
  { code: "referrals",     nameZh: "内推",              nameEn: "Referrals",           order: 170 },
  { code: "wechat",        nameZh: "微信",              nameEn: "WeChat",              order: 180 },
  { code: "network",       nameZh: "人脉推荐",          nameEn: "Network Referral",    order: 190 },
  { code: "cold_call",     nameZh: "Cold Call",         nameEn: "Cold Call",           order: 200 },
  { code: "wx_applet",     nameZh: "微信小程序",        nameEn: "WeiXin Applet",       order: 210 },
  { code: "crm_applet",    nameZh: "CRM 小程序",        nameEn: "CRM Applet",          order: 220 },
  { code: "fcgme",       nameZh: "官方门户",          nameEn: "Portal",              order: 230 },
  { code: "others",        nameZh: "其他",              nameEn: "Others",              order: 240 },
  { code: "51jingying",    nameZh: "无忧精英",          nameEn: "51 Jingying",         order: 250 },
  { code: "highpin",       nameZh: "智联卓聘",          nameEn: "HighPin",             order: 260 },
  { code: "liepin_hr",     nameZh: "猎聘-企业版",       nameEn: "Liepin-Enterprise",   order: 270 },
  { code: "linkedin_recruit", nameZh: "LinkedIn 招聘版", nameEn: "LinkedIn Recruiter", order: 280 },
];
const upsertChannel = db.prepare(`
  INSERT OR IGNORE INTO "Channel" ("id","workspaceId","code","nameZh","nameEn","status","order","createdAt","updatedAt")
  VALUES (?,NULL,?,?,?,'enabled',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
`);
for (const c of channelSeed) {
  upsertChannel.run(`ch-builtin-${c.code}`, c.code, c.nameZh, c.nameEn, c.order);
}
console.log(`[init-db] Seeded ${channelSeed.length} built-in channels (同类 ATS /settings/channel)`);

// v0.8.11: seed 4 类字典 (参考同类 ATS /settings/params, 4 tab)
// 行业 (21 个一级行业) / 职能 (8 个一级) / 职级 (7 个 P3-P9) / 城市 (12 个一二线)
const dictionarySeed = [
  // 行业 (21 一级)
  { category: "industry", code: "internet",    nameZh: "互联网科技",      nameEn: "Internet Tech",     order: 100 },
  { category: "industry", code: "it",          nameZh: "信息技术",        nameEn: "Information Tech",  order: 110 },
  { category: "industry", code: "semiconductor", nameZh: "芯片/半导体",    nameEn: "Semiconductor",     order: 120 },
  { category: "industry", code: "consumer_elec", nameZh: "消费电子",       nameEn: "Consumer Elec.",    order: 130 },
  { category: "industry", code: "telecom",     nameZh: "电子/通讯",        nameEn: "Telecom",           order: 140 },
  { category: "industry", code: "finance",     nameZh: "金融",            nameEn: "Finance",           order: 150 },
  { category: "industry", code: "healthcare",  nameZh: "医药/健康",        nameEn: "Healthcare",        order: 160 },
  { category: "industry", code: "manufacturing", nameZh: "工业/制造",      nameEn: "Manufacturing",     order: 170 },
  { category: "industry", code: "energy",      nameZh: "能源/环保",        nameEn: "Energy",            order: 180 },
  { category: "industry", code: "raw_material", nameZh: "原材料",         nameEn: "Raw Material",      order: 190 },
  { category: "industry", code: "chemical",    nameZh: "化工",            nameEn: "Chemical",          order: 200 },
  { category: "industry", code: "consumer",    nameZh: "消费品",          nameEn: "Consumer Goods",    order: 210 },
  { category: "industry", code: "real_estate", nameZh: "房地产",          nameEn: "Real Estate",       order: 220 },
  { category: "industry", code: "logistics",   nameZh: "运输/贸易",        nameEn: "Logistics",         order: 230 },
  { category: "industry", code: "lifestyle",   nameZh: "人生活服务",        nameEn: "Lifestyle Service", order: 240 },
  { category: "industry", code: "professional", nameZh: "专业服务",         nameEn: "Professional Svc",  order: 250 },
  { category: "industry", code: "media",       nameZh: "广告/文娱",        nameEn: "Media/Entertain",   order: 260 },
  { category: "industry", code: "education",   nameZh: "教育/培训",        nameEn: "Education",         order: 270 },
  { category: "industry", code: "agriculture", nameZh: "农林牧渔",         nameEn: "Agriculture",       order: 280 },
  { category: "industry", code: "government",  nameZh: "政府/公共事业",     nameEn: "Government",        order: 290 },
  { category: "industry", code: "other",       nameZh: "其他",            nameEn: "Other",             order: 999 },
  // 职能 (8 一级)
  { category: "function", code: "tech",        nameZh: "技术",            nameEn: "Engineering",       order: 100 },
  { category: "function", code: "product",     nameZh: "产品",            nameEn: "Product",           order: 110 },
  { category: "function", code: "design",      nameZh: "设计",            nameEn: "Design",            order: 120 },
  { category: "function", code: "operation",   nameZh: "运营",            nameEn: "Operations",        order: 130 },
  { category: "function", code: "marketing",   nameZh: "市场",            nameEn: "Marketing",         order: 140 },
  { category: "function", code: "sales",       nameZh: "销售",            nameEn: "Sales",             order: 150 },
  { category: "function", code: "hr",          nameZh: "HR",              nameEn: "HR",                order: 160 },
  { category: "function", code: "finance",     nameZh: "财务",            nameEn: "Finance",           order: 170 },
  // 职级 (7 个 P3-P9, AI Hunter 通用)
  { category: "level", code: "P3", nameZh: "P3 初级",   nameEn: "P3 Junior",    order: 100 },
  { category: "level", code: "P4", nameZh: "P4 中级",   nameEn: "P4 Mid",       order: 110 },
  { category: "level", code: "P5", nameZh: "P5 高级",   nameEn: "P5 Senior",    order: 120 },
  { category: "level", code: "P6", nameZh: "P6 资深",   nameEn: "P6 Staff",     order: 130 },
  { category: "level", code: "P7", nameZh: "P7 专家",   nameEn: "P7 Principal", order: 140 },
  { category: "level", code: "P8", nameZh: "P8 总监",   nameEn: "P8 Director",  order: 150 },
  { category: "level", code: "P9", nameZh: "P9 VP",    nameEn: "P9 VP",        order: 160 },
  // 城市 (12 个一二线)
  { category: "city", code: "beijing",   nameZh: "北京",  nameEn: "Beijing",  order: 100 },
  { category: "city", code: "shanghai",  nameZh: "上海",  nameEn: "Shanghai", order: 110 },
  { category: "city", code: "guangzhou", nameZh: "广州",  nameEn: "Guangzhou", order: 120 },
  { category: "city", code: "shenzhen",  nameZh: "深圳",  nameEn: "Shenzhen", order: 130 },
  { category: "city", code: "hangzhou",  nameZh: "杭州",  nameEn: "Hangzhou", order: 140 },
  { category: "city", code: "chengdu",   nameZh: "成都",  nameEn: "Chengdu",  order: 150 },
  { category: "city", code: "nanjing",   nameZh: "南京",  nameEn: "Nanjing",  order: 160 },
  { category: "city", code: "wuhan",     nameZh: "武汉",  nameEn: "Wuhan",    order: 170 },
  { category: "city", code: "xian",      nameZh: "西安",  nameEn: "Xi'an",    order: 180 },
  { category: "city", code: "suzhou",    nameZh: "苏州",  nameEn: "Suzhou",   order: 190 },
  { category: "city", code: "chongqing", nameZh: "重庆",  nameEn: "Chongqing", order: 200 },
  { category: "city", code: "changsha",  nameZh: "长沙",  nameEn: "Changsha", order: 210 },
];
const upsertDict = db.prepare(`
  INSERT OR IGNORE INTO "Dictionary" ("id","category","parentId","code","nameZh","nameEn","order","isLeaf","status","createdAt","updatedAt")
  VALUES (?,?,NULL,?,?,?,?,1,'enabled',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
`);
for (const d of dictionarySeed) {
  upsertDict.run(`dict-${d.category}-${d.code}`, d.category, d.code, d.nameZh, d.nameEn || null, d.order);
}
console.log(`[init-db] Seeded ${dictionarySeed.length} dictionary entries (industry/function/level/city)`);

// v0.7.8: seed 3 条 OKR (u-1 录 2 条, u-7 录 1 条; 用于页面有数据展示)
const okrSeed = [
  {
    id: 'okr-u1-q3-2026',
    userId: 'u-1',
    period: 'quarterly',
    periodStart: '2026-07-01',
    periodEnd: '2026-09-30',
    objective: 'Q3 完成 5 单, 营收 ¥280K, 维护 30+ 活跃人才池',
    keyResults: JSON.stringify([
      { id: 'kr-u1-q3-1', templateId: 'kr_template_recommend_contact', title: '推荐对接人', unit: '人', target: 20, current: 14, direction: 'up', weight: 0.1, category: '拓源' },
      { id: 'kr-u1-q3-2', templateId: 'kr_template_recommend_client', title: '推荐客户', unit: '家', target: 10, current: 7, direction: 'up', weight: 0.1, category: '拓源' },
      { id: 'kr-u1-q3-3', templateId: 'kr_template_call_volume', title: '电话量', unit: '次', target: 200, current: 180, direction: 'up', weight: 0.1, category: '拓源' },
      { id: 'kr-u1-q3-4', templateId: 'kr_template_new_candidate', title: '新增人才', unit: '人', target: 30, current: 24, direction: 'up', weight: 0.1, category: '池子' },
      { id: 'kr-u1-q3-5', templateId: 'kr_template_candidate_comm', title: '人才沟通', unit: '次', target: 80, current: 96, direction: 'up', weight: 0.1, category: '池子' },
      { id: 'kr-u1-q3-6', templateId: 'kr_template_first_interview', title: '一面', unit: '次', target: 15, current: 9, direction: 'up', weight: 0.1, category: '转化' },
      { id: 'kr-u1-q3-7', templateId: 'kr_template_final_interview', title: '终面', unit: '次', target: 8, current: 5, direction: 'up', weight: 0.1, category: '转化' },
      { id: 'kr-u1-q3-8', templateId: 'kr_template_offer', title: 'Offer', unit: '个', target: 5, current: 3, direction: 'up', weight: 0.1, category: '转化' },
      { id: 'kr-u1-q3-9', templateId: 'kr_template_offer_revenue', title: 'Offer 业绩', unit: '元', target: 280000, current: 186000, direction: 'up', weight: 0.1, category: '业绩' },
      { id: 'kr-u1-q3-10', templateId: 'kr_template_payment_revenue', title: '回款业绩', unit: '元', target: 200000, current: 120000, direction: 'up', weight: 0.1, category: '业绩' },
    ]),
    status: 'active',
    progress: 0.65,
    health: 'at_risk',
    autoTrack: 0,
    pushedFeishu: 0,
  },
  {
    id: 'okr-u1-q2-2026',
    userId: 'u-1',
    period: 'quarterly',
    periodStart: '2026-04-01',
    periodEnd: '2026-06-30',
    objective: 'Q2 完成 4 单, 维护 25+ 池子',
    keyResults: JSON.stringify([
      { id: 'kr-u1-q2-1', title: '成单', unit: '单', target: 4, current: 4, direction: 'up', weight: 0.5, category: '转化' },
      { id: 'kr-u1-q2-2', title: '活跃池', unit: '人', target: 25, current: 28, direction: 'up', weight: 0.5, category: '池子' },
    ]),
    status: 'active',
    progress: 1.0,
    health: 'on_track',
    autoTrack: 0,
    pushedFeishu: 0,
  },
  {
    id: 'okr-u7-q3-2026',
    userId: 'u-7',
    period: 'quarterly',
    periodStart: '2026-07-01',
    periodEnd: '2026-09-30',
    objective: 'Q3 事业三部业绩 ¥800K, 团队 8 单',
    keyResults: JSON.stringify([
      { id: 'kr-u7-q3-1', title: '团队 Offer', unit: '个', target: 8, current: 4, direction: 'up', weight: 0.5, category: '转化' },
      { id: 'kr-u7-q3-2', title: '团队 Offer 业绩', unit: '元', target: 800000, current: 380000, direction: 'up', weight: 0.5, category: '业绩' },
    ]),
    status: 'active',
    progress: 0.5,
    health: 'at_risk',
    autoTrack: 0,
    pushedFeishu: 0,
  },
];
const upsertOkr = db.prepare(`
  INSERT OR REPLACE INTO "Okr"
    ("id","workspaceId","userId","period","periodStart","periodEnd","objective","keyResults","status","progress","health","autoTrack","pushedFeishu","createdAt","updatedAt")
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
`);
for (const o of okrSeed) {
  upsertOkr.run(o.id, wsId, o.userId, o.period, o.periodStart, o.periodEnd, o.objective, o.keyResults, o.status, o.progress, o.health, o.autoTrack, o.pushedFeishu);
}
console.log(`[init-db] Seeded ${okrSeed.length} OKR (u-1 × 2, u-7 × 1)`);

// 1 个 demo project
db.prepare(`
  INSERT OR IGNORE INTO "Project"
    ("id","workspaceId","title","jdText","jdParsed","profileRaw","profile","profilePresetId","budget","feePercent","stage","status","stalledDays","ownerId")
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
`).run(
  'proj-demo-001', wsId,
  '高级产品经理 - SaaS 方向',
  '5 年以上互联网产品经理经验,负责过 B 端 SaaS 产品,熟悉企业服务全流程。',
  '{"level":"senior","domain":"B2B SaaS","experience_years":5}',
  '5 年以上产品,带过团队,B 端 SaaS 背景',
  '{"experience_years":5,"domain":"B2B SaaS","management":true}',
  'preset-builtin-04', 50, 25, 'sourced', 'active', 0, userId
);
console.log(`[init-db] Seeded 1 demo project`);

db.close();

const st = statSync(DB_PATH);
console.log(`[init-db] ✅ Done. DB size: ${st.size} bytes (${(st.size / 1024).toFixed(1)} KB)`);
console.log(`[init-db] Path: ${DB_PATH}`);
console.log(`[init-db] Tables: ${TABLES.length} (2026-12-28 起与 prisma/schema.prisma 全量对齐)`);
console.log(`[init-db] Seed: 1 workspace + 1 user (维护者) + 9 preset + 1 project`);
