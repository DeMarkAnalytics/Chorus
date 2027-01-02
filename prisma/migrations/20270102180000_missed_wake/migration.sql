-- CreateTable
CREATE TABLE "MissedWake" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "agentUuid" TEXT NOT NULL,
    "notificationUuid" TEXT NOT NULL,
    "itemType" TEXT NOT NULL,
    "itemUuid" TEXT NOT NULL,
    "target" JSONB NOT NULL,
    "closedWhenSent" BOOLEAN NOT NULL,
    "assignedWhenSent" BOOLEAN NOT NULL,
    "openPullRequests" JSONB NOT NULL DEFAULT '[]',
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "sentAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "turnUuid" TEXT,

    CONSTRAINT "MissedWake_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "MissedWake_notificationUuid_key" ON "MissedWake"("notificationUuid");

-- CreateIndex
CREATE INDEX "MissedWake_state_sentAt_idx" ON "MissedWake"("state", "sentAt");

-- CreateIndex
CREATE INDEX "MissedWake_agentUuid_state_idx" ON "MissedWake"("agentUuid", "state");
