-- CreateTable
CREATE TABLE "User" (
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "User_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "feishuCorpId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Candidate" (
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
    "autoRegenerateOnJoin" BOOLEAN NOT NULL DEFAULT false,
    "originalOwnerId" TEXT,
    "ownerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Candidate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Candidate_originalOwnerId_fkey" FOREIGN KEY ("originalOwnerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Candidate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Client" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "industry" TEXT,
    "size" TEXT,
    "funding" TEXT,
    "tag" TEXT NOT NULL DEFAULT 'PS',
    "health" TEXT NOT NULL DEFAULT 'GOOD',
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Client_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Client_maintainerId_fkey" FOREIGN KEY ("maintainerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "clientId" TEXT,
    "jdText" TEXT,
    "jdParsed" TEXT,
    "profileRaw" TEXT,
    "profile" TEXT,
    "profilePresetId" TEXT,
    "budget" REAL,
    "feePercent" REAL,
    "stage" TEXT NOT NULL DEFAULT 'sourced',
    "status" TEXT NOT NULL DEFAULT 'active',
    "stalledDays" INTEGER NOT NULL DEFAULT 0,
    "clientContact" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'P1',
    "industry" TEXT,
    "jobFunction" TEXT,
    "city" TEXT,
    "address" TEXT,
    "feeRate" REAL,
    "guaranteeMonths" INTEGER,
    "exclusivity" BOOLEAN NOT NULL DEFAULT false,
    "companySize" TEXT,
    "urgentReason" TEXT,
    "salaryMin" REAL,
    "salaryMax" REAL,
    "highlight" TEXT,
    "ownerId" TEXT NOT NULL,
    "mainConsultantId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Project_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Project_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Project_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Project_mainConsultantId_fkey" FOREIGN KEY ("mainConsultantId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProjectCandidate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'sourced',
    "assessmentId" TEXT,
    "stageHistory" TEXT,
    "profileRegeneratedAt" DATETIME,
    "profileData" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProjectCandidate_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProjectCandidate_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProjectCandidate_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProjectCandidateStageEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectCandidateId" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT NOT NULL,
    "note" TEXT,
    "byUserId" TEXT NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectCandidateStageEvent_projectCandidateId_fkey" FOREIGN KEY ("projectCandidateId") REFERENCES "ProjectCandidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ProjectCandidateStageEvent_byUserId_fkey" FOREIGN KEY ("byUserId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Interview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectCandidateId" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "type" TEXT NOT NULL DEFAULT 'onsite',
    "scheduledAt" DATETIME NOT NULL,
    "durationMin" INTEGER NOT NULL DEFAULT 60,
    "location" TEXT,
    "interviewerIds" TEXT,
    "feedback" TEXT,
    "score" INTEGER,
    "recommendation" TEXT,
    "dimensions" TEXT,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "communicationId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Interview_projectCandidateId_fkey" FOREIGN KEY ("projectCandidateId") REFERENCES "ProjectCandidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CandidateAttachment" (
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
    "uploadedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CandidateAttachment_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Assessment" (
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
);

-- CreateTable
CREATE TABLE "WorkExperience" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "WorkExperience_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProjectExperience" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProjectExperience_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Education" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Education_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Communication" (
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
    "calendarEventId" TEXT,
    "calendarSyncedAt" DATETIME,
    "calendarSyncStatus" TEXT,
    CONSTRAINT "Communication_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Report" (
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
);

-- CreateTable
CREATE TABLE "TalentProfilePreset" (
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
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Okr" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Okr_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Okr_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FeishuIntegration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "appSecret" TEXT NOT NULL,
    "corpId" TEXT,
    "notifyOn" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "installedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "FeishuNotification" (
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
);

-- CreateTable
CREATE TABLE "AuditLog" (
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
);

-- CreateTable
CREATE TABLE "LLMProvider" (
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
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "LLMModel" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LLMModel_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "LLMProvider" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LLMKey" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "LLMKey_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "LLMModel" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LLMUsage" (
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
);

-- CreateTable
CREATE TABLE "LLMUsageLog" (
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
);

-- CreateTable
CREATE TABLE "JobShare" (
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
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Task" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Task_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "JobApplication" (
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
);

-- CreateTable
CREATE TABLE "Offer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "clientId" TEXT,
    "position" TEXT NOT NULL,
    "salary" REAL NOT NULL,
    "startDate" DATETIME,
    "expireDate" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "invoiceId" TEXT,
    "createdById" TEXT NOT NULL,
    "ownerConsultantId" TEXT,
    "statusHistory" TEXT DEFAULT '[]',
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Offer_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Offer_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Offer_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Offer_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Offer_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Offer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "taxRate" REAL NOT NULL DEFAULT 0.06,
    "taxAmount" REAL NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "requestedById" TEXT NOT NULL,
    "requestedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "financeApprovedById" TEXT,
    "financeApprovedAt" DATETIME,
    "paidAt" DATETIME,
    "note" TEXT,
    "invoiceNumber" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Invoice_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invoice_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invoice_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Invoice_financeApprovedById_fkey" FOREIGN KEY ("financeApprovedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Contract" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Contract_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Contract_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Contract_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ClientContact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "position" TEXT,
    "notes" TEXT,
    "ownerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ClientContact_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ClientContact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ClientMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'viewer',
    "accessLevel" TEXT NOT NULL DEFAULT 'name_only',
    "invitedById" TEXT,
    "invitedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ClientMember_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ClientMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProjectMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'consultant',
    "joinedById" TEXT NOT NULL,
    "joinedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StageAdviceLog" (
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
);

-- CreateTable
CREATE TABLE "CompanySetting" (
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
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Channel" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "code" TEXT NOT NULL,
    "nameZh" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'enabled',
    "order" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Dictionary" (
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
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ErrorLog" (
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
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "XiaoyouChatMessage" (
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
);

-- CreateTable
CREATE TABLE "XiaoyouNote" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "XiaoyouNote_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_lastEditorId_fkey" FOREIGN KEY ("lastEditorId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouNote_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "KnowledgeEntry" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "KnowledgeEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "KnowledgeEntry_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "KnowledgeVersion" (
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
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_feishuUserId_key" ON "User"("feishuUserId");

-- CreateIndex
CREATE UNIQUE INDEX "User_openId_key" ON "User"("openId");

-- CreateIndex
CREATE UNIQUE INDEX "User_phone_key" ON "User"("phone");

-- CreateIndex
CREATE INDEX "User_workspaceId_idx" ON "User"("workspaceId");

-- CreateIndex
CREATE INDEX "User_role_idx" ON "User"("role");

-- CreateIndex
CREATE INDEX "User_phone_idx" ON "User"("phone");

-- CreateIndex
CREATE INDEX "Candidate_workspaceId_idx" ON "Candidate"("workspaceId");

-- CreateIndex
CREATE INDEX "Candidate_name_idx" ON "Candidate"("name");

-- CreateIndex
CREATE INDEX "Candidate_email_idx" ON "Candidate"("email");

-- CreateIndex
CREATE INDEX "Candidate_phone_idx" ON "Candidate"("phone");

-- CreateIndex
CREATE INDEX "Candidate_mergedFromCandidateId_idx" ON "Candidate"("mergedFromCandidateId");

-- CreateIndex
CREATE INDEX "Client_workspaceId_idx" ON "Client"("workspaceId");

-- CreateIndex
CREATE INDEX "Client_maintainerId_idx" ON "Client"("maintainerId");

-- CreateIndex
CREATE INDEX "Project_workspaceId_idx" ON "Project"("workspaceId");

-- CreateIndex
CREATE INDEX "Project_stage_idx" ON "Project"("stage");

-- CreateIndex
CREATE INDEX "Project_mainConsultantId_idx" ON "Project"("mainConsultantId");

-- CreateIndex
CREATE INDEX "ProjectCandidate_projectId_idx" ON "ProjectCandidate"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectCandidate_projectId_candidateId_key" ON "ProjectCandidate"("projectId", "candidateId");

-- CreateIndex
CREATE INDEX "ProjectCandidateStageEvent_projectCandidateId_at_idx" ON "ProjectCandidateStageEvent"("projectCandidateId", "at");

-- CreateIndex
CREATE INDEX "ProjectCandidateStageEvent_byUserId_at_idx" ON "ProjectCandidateStageEvent"("byUserId", "at");

-- CreateIndex
CREATE INDEX "Interview_projectCandidateId_idx" ON "Interview"("projectCandidateId");

-- CreateIndex
CREATE INDEX "Interview_scheduledAt_idx" ON "Interview"("scheduledAt");

-- CreateIndex
CREATE INDEX "Interview_status_idx" ON "Interview"("status");

-- CreateIndex
CREATE INDEX "CandidateAttachment_candidateId_idx" ON "CandidateAttachment"("candidateId");

-- CreateIndex
CREATE INDEX "CandidateAttachment_candidateId_type_idx" ON "CandidateAttachment"("candidateId", "type");

-- CreateIndex
CREATE INDEX "Assessment_candidateId_idx" ON "Assessment"("candidateId");

-- CreateIndex
CREATE INDEX "Assessment_projectId_idx" ON "Assessment"("projectId");

-- CreateIndex
CREATE INDEX "WorkExperience_candidateId_order_idx" ON "WorkExperience"("candidateId", "order");

-- CreateIndex
CREATE INDEX "ProjectExperience_candidateId_order_idx" ON "ProjectExperience"("candidateId", "order");

-- CreateIndex
CREATE INDEX "Education_candidateId_order_idx" ON "Education"("candidateId", "order");

-- CreateIndex
CREATE INDEX "Communication_candidateId_idx" ON "Communication"("candidateId");

-- CreateIndex
CREATE INDEX "Communication_occurredAt_idx" ON "Communication"("occurredAt");

-- CreateIndex
CREATE INDEX "Communication_calendarEventId_idx" ON "Communication"("calendarEventId");

-- CreateIndex
CREATE INDEX "Report_type_idx" ON "Report"("type");

-- CreateIndex
CREATE INDEX "Report_projectId_idx" ON "Report"("projectId");

-- CreateIndex
CREATE INDEX "Report_candidateId_idx" ON "Report"("candidateId");

-- CreateIndex
CREATE INDEX "TalentProfilePreset_category_idx" ON "TalentProfilePreset"("category");

-- CreateIndex
CREATE INDEX "TalentProfilePreset_workspaceId_idx" ON "TalentProfilePreset"("workspaceId");

-- CreateIndex
CREATE INDEX "Okr_userId_idx" ON "Okr"("userId");

-- CreateIndex
CREATE INDEX "Okr_period_idx" ON "Okr"("period");

-- CreateIndex
CREATE INDEX "Okr_workspaceId_idx" ON "Okr"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "FeishuIntegration_workspaceId_key" ON "FeishuIntegration"("workspaceId");

-- CreateIndex
CREATE INDEX "FeishuNotification_workspaceId_status_idx" ON "FeishuNotification"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_action_idx" ON "AuditLog"("workspaceId", "action");

-- CreateIndex
CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");

-- CreateIndex
CREATE INDEX "AuditLog_resourceType_resourceId_idx" ON "AuditLog"("resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "LLMProvider_workspaceId_idx" ON "LLMProvider"("workspaceId");

-- CreateIndex
CREATE INDEX "LLMProvider_name_idx" ON "LLMProvider"("name");

-- CreateIndex
CREATE UNIQUE INDEX "LLMProvider_workspaceId_name_key" ON "LLMProvider"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "LLMModel_providerId_idx" ON "LLMModel"("providerId");

-- CreateIndex
CREATE UNIQUE INDEX "LLMModel_providerId_name_key" ON "LLMModel"("providerId", "name");

-- CreateIndex
CREATE INDEX "LLMKey_modelId_idx" ON "LLMKey"("modelId");

-- CreateIndex
CREATE INDEX "LLMKey_priority_idx" ON "LLMKey"("priority");

-- CreateIndex
CREATE INDEX "LLMKey_modelId_isActive_isDead_idx" ON "LLMKey"("modelId", "isActive", "isDead");

-- CreateIndex
CREATE INDEX "LLMUsage_keyId_createdAt_idx" ON "LLMUsage"("keyId", "createdAt");

-- CreateIndex
CREATE INDEX "LLMUsage_modelName_createdAt_idx" ON "LLMUsage"("modelName", "createdAt");

-- CreateIndex
CREATE INDEX "LLMUsage_caller_createdAt_idx" ON "LLMUsage"("caller", "createdAt");

-- CreateIndex
CREATE INDEX "LLMUsageLog_keyId_createdAt_idx" ON "LLMUsageLog"("keyId", "createdAt");

-- CreateIndex
CREATE INDEX "LLMUsageLog_createdAt_idx" ON "LLMUsageLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "JobShare_shareToken_key" ON "JobShare"("shareToken");

-- CreateIndex
CREATE INDEX "JobShare_shareToken_idx" ON "JobShare"("shareToken");

-- CreateIndex
CREATE INDEX "JobShare_projectId_idx" ON "JobShare"("projectId");

-- CreateIndex
CREATE INDEX "JobShare_createdById_idx" ON "JobShare"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "Task_externalUid_key" ON "Task"("externalUid");

-- CreateIndex
CREATE INDEX "Task_workspaceId_idx" ON "Task"("workspaceId");

-- CreateIndex
CREATE INDEX "Task_ownerId_idx" ON "Task"("ownerId");

-- CreateIndex
CREATE INDEX "Task_assigneeId_idx" ON "Task"("assigneeId");

-- CreateIndex
CREATE INDEX "Task_candidateId_idx" ON "Task"("candidateId");

-- CreateIndex
CREATE INDEX "Task_status_idx" ON "Task"("status");

-- CreateIndex
CREATE INDEX "Task_dueDate_idx" ON "Task"("dueDate");

-- CreateIndex
CREATE INDEX "Task_externalUid_idx" ON "Task"("externalUid");

-- CreateIndex
CREATE INDEX "JobApplication_shareId_idx" ON "JobApplication"("shareId");

-- CreateIndex
CREATE INDEX "JobApplication_createdAt_idx" ON "JobApplication"("createdAt");

-- CreateIndex
CREATE INDEX "Offer_workspaceId_idx" ON "Offer"("workspaceId");

-- CreateIndex
CREATE INDEX "Offer_candidateId_idx" ON "Offer"("candidateId");

-- CreateIndex
CREATE INDEX "Offer_projectId_idx" ON "Offer"("projectId");

-- CreateIndex
CREATE INDEX "Offer_clientId_idx" ON "Offer"("clientId");

-- CreateIndex
CREATE INDEX "Offer_status_idx" ON "Offer"("status");

-- CreateIndex
CREATE INDEX "Offer_createdById_idx" ON "Offer"("createdById");

-- CreateIndex
CREATE INDEX "Invoice_workspaceId_idx" ON "Invoice"("workspaceId");

-- CreateIndex
CREATE INDEX "Invoice_clientId_idx" ON "Invoice"("clientId");

-- CreateIndex
CREATE INDEX "Invoice_status_idx" ON "Invoice"("status");

-- CreateIndex
CREATE INDEX "Contract_workspaceId_idx" ON "Contract"("workspaceId");

-- CreateIndex
CREATE INDEX "Contract_clientId_idx" ON "Contract"("clientId");

-- CreateIndex
CREATE INDEX "Contract_projectId_idx" ON "Contract"("projectId");

-- CreateIndex
CREATE INDEX "ClientContact_clientId_idx" ON "ClientContact"("clientId");

-- CreateIndex
CREATE INDEX "ClientContact_ownerId_idx" ON "ClientContact"("ownerId");

-- CreateIndex
CREATE INDEX "ClientMember_clientId_idx" ON "ClientMember"("clientId");

-- CreateIndex
CREATE INDEX "ClientMember_userId_idx" ON "ClientMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientMember_clientId_userId_key" ON "ClientMember"("clientId", "userId");

-- CreateIndex
CREATE INDEX "ProjectMember_projectId_idx" ON "ProjectMember"("projectId");

-- CreateIndex
CREATE INDEX "ProjectMember_userId_idx" ON "ProjectMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectMember_projectId_userId_key" ON "ProjectMember"("projectId", "userId");

-- CreateIndex
CREATE INDEX "StageAdviceLog_projectCandidateId_idx" ON "StageAdviceLog"("projectCandidateId");

-- CreateIndex
CREATE INDEX "StageAdviceLog_candidateId_idx" ON "StageAdviceLog"("candidateId");

-- CreateIndex
CREATE INDEX "StageAdviceLog_hrDecision_idx" ON "StageAdviceLog"("hrDecision");

-- CreateIndex
CREATE INDEX "StageAdviceLog_hrDecisionReasonCode_idx" ON "StageAdviceLog"("hrDecisionReasonCode");

-- CreateIndex
CREATE INDEX "StageAdviceLog_createdAt_idx" ON "StageAdviceLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CompanySetting_workspaceId_key" ON "CompanySetting"("workspaceId");

-- CreateIndex
CREATE INDEX "CompanySetting_workspaceId_idx" ON "CompanySetting"("workspaceId");

-- CreateIndex
CREATE INDEX "Channel_workspaceId_status_order_idx" ON "Channel"("workspaceId", "status", "order");

-- CreateIndex
CREATE UNIQUE INDEX "Channel_workspaceId_code_key" ON "Channel"("workspaceId", "code");

-- CreateIndex
CREATE INDEX "Dictionary_category_parentId_order_idx" ON "Dictionary"("category", "parentId", "order");

-- CreateIndex
CREATE INDEX "Dictionary_category_status_idx" ON "Dictionary"("category", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Dictionary_category_code_key" ON "Dictionary"("category", "code");

-- CreateIndex
CREATE INDEX "ErrorLog_level_createdAt_idx" ON "ErrorLog"("level", "createdAt");

-- CreateIndex
CREATE INDEX "ErrorLog_source_createdAt_idx" ON "ErrorLog"("source", "createdAt");

-- CreateIndex
CREATE INDEX "ErrorLog_fingerprint_lastSeenAt_idx" ON "ErrorLog"("fingerprint", "lastSeenAt");

-- CreateIndex
CREATE INDEX "ErrorLog_userId_createdAt_idx" ON "ErrorLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "ErrorLog_feishuNotified_createdAt_idx" ON "ErrorLog"("feishuNotified", "createdAt");

-- CreateIndex
CREATE INDEX "ErrorLog_resolved_createdAt_idx" ON "ErrorLog"("resolved", "createdAt");

-- CreateIndex
CREATE INDEX "XiaoyouChatMessage_sessionKey_createdAt_idx" ON "XiaoyouChatMessage"("sessionKey", "createdAt");

-- CreateIndex
CREATE INDEX "XiaoyouChatMessage_userId_createdAt_idx" ON "XiaoyouChatMessage"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "XiaoyouChatMessage_createdAt_idx" ON "XiaoyouChatMessage"("createdAt");

-- CreateIndex
CREATE INDEX "XiaoyouChatMessage_source_idx" ON "XiaoyouChatMessage"("source");

-- CreateIndex
CREATE INDEX "XiaoyouNote_workspaceId_userId_idx" ON "XiaoyouNote"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "XiaoyouNote_workspaceId_category_idx" ON "XiaoyouNote"("workspaceId", "category");

-- CreateIndex
CREATE INDEX "XiaoyouNote_workspaceId_createdAt_idx" ON "XiaoyouNote"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "XiaoyouNote_candidateId_idx" ON "XiaoyouNote"("candidateId");

-- CreateIndex
CREATE INDEX "XiaoyouNote_projectId_idx" ON "XiaoyouNote"("projectId");

-- CreateIndex
CREATE INDEX "XiaoyouNote_pinned_idx" ON "XiaoyouNote"("pinned");

-- CreateIndex
CREATE INDEX "XiaoyouNote_deletedAt_idx" ON "XiaoyouNote"("deletedAt");

-- CreateIndex
CREATE INDEX "KnowledgeEntry_workspaceId_category_idx" ON "KnowledgeEntry"("workspaceId", "category");

-- CreateIndex
CREATE INDEX "KnowledgeEntry_workspaceId_createdAt_idx" ON "KnowledgeEntry"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "KnowledgeEntry_workspaceId_deletedAt_idx" ON "KnowledgeEntry"("workspaceId", "deletedAt");

-- CreateIndex
CREATE INDEX "KnowledgeEntry_createdById_idx" ON "KnowledgeEntry"("createdById");

-- CreateIndex
CREATE INDEX "KnowledgeVersion_entryId_version_idx" ON "KnowledgeVersion"("entryId", "version");

-- CreateIndex
CREATE INDEX "KnowledgeVersion_changedById_idx" ON "KnowledgeVersion"("changedById");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeVersion_entryId_version_key" ON "KnowledgeVersion"("entryId", "version");
