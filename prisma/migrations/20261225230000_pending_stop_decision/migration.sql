CREATE TABLE "PendingStopDecision" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "agentUuid" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "itemVersion" TEXT NOT NULL,
    "dismissedAt" TIMESTAMP(3),
    "wakeState" TEXT,
    "wakeAt" TIMESTAMP(3),
    "blockedSince" TIMESTAMP(3),
    "stoppedAt" TIMESTAMP(3) NOT NULL,
    "requestedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "resumeTurnUuid" TEXT,
    "resumeStartedAt" TIMESTAMP(3),
    "previousStartedAt" TIMESTAMP(3),
    "resumedFrom" TEXT,
    "decidedByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PendingStopDecision_pkey" PRIMARY KEY ("uuid")
);

CREATE UNIQUE INDEX "PendingStopDecision_companyUuid_itemKey_itemVersion_key" ON "PendingStopDecision"("companyUuid", "itemKey", "itemVersion");
CREATE INDEX "PendingStopDecision_wakeState_idx" ON "PendingStopDecision"("wakeState");
CREATE INDEX "PendingStopDecision_agentUuid_idx" ON "PendingStopDecision"("agentUuid");
CREATE INDEX "PendingStopDecision_resumeTurnUuid_idx" ON "PendingStopDecision"("resumeTurnUuid");

ALTER TABLE "DaemonExecution" ADD COLUMN "streamLostAt" TIMESTAMP(3);
