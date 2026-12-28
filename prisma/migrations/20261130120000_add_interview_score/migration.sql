-- 面试分项评分表 (软技能四条 measured 数据源)
--
-- 为什么这份 SQL 是纯新增:
--   本地 dev.db 里已有 38 个真实候选人, 且历史上结构变更一直用 `prisma db push` 维护
--   (库里没有 _prisma_migrations 表, 三份老迁移从没被 apply 过)。一旦让 prisma
--   重建表做 diff, 有丢数据的风险。所以这里只做 CREATE TABLE + CREATE INDEX,
--   不碰任何现有表, 可以安全地直接在 dev.db 上执行。
--
--   projectId 故意不建外键: 项目/岗位被归档清理时, 面试评分作为候选人历史证据应保留,
--   不能被级联删除。

-- CreateTable
CREATE TABLE "InterviewScore" (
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InterviewScore_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "InterviewScore_candidateId_idx" ON "InterviewScore"("candidateId");
