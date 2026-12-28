-- CreateTable
CREATE TABLE "XiaoyouSession" (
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
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "XiaoyouSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "XiaoyouSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "XiaoyouSessionEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "XiaoyouSessionEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "XiaoyouSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "XiaoyouSession_workspaceId_userId_updatedAt_idx" ON "XiaoyouSession"("workspaceId", "userId", "updatedAt");

-- CreateIndex
CREATE INDEX "XiaoyouSession_workspaceId_archived_updatedAt_idx" ON "XiaoyouSession"("workspaceId", "archived", "updatedAt");

-- CreateIndex
CREATE INDEX "XiaoyouSession_userId_archived_idx" ON "XiaoyouSession"("userId", "archived");

-- CreateIndex
CREATE INDEX "XiaoyouSession_candidateId_idx" ON "XiaoyouSession"("candidateId");

-- CreateIndex
CREATE INDEX "XiaoyouSessionEvent_sessionId_idx" ON "XiaoyouSessionEvent"("sessionId");

-- CreateIndex
CREATE INDEX "XiaoyouSessionEvent_sessionId_pinned_idx" ON "XiaoyouSessionEvent"("sessionId", "pinned");

-- CreateIndex
CREATE INDEX "XiaoyouSessionEvent_type_idx" ON "XiaoyouSessionEvent"("type");
