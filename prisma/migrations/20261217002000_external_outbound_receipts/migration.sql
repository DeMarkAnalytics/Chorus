CREATE TABLE "ExternalOutboundReceipt" (
    "uuid" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "thread" TEXT NOT NULL,
    "agentUuid" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalOutboundReceipt_pkey" PRIMARY KEY ("uuid")
);

CREATE INDEX "ExternalOutboundReceipt_due_idx" ON "ExternalOutboundReceipt"("provider", "companyUuid", "nextAttemptAt");
CREATE INDEX "ExternalOutboundReceipt_thread_idx" ON "ExternalOutboundReceipt"("provider", "companyUuid", "channel", "thread");
CREATE INDEX "ExternalOutboundReceipt_provider_createdAt_idx" ON "ExternalOutboundReceipt"("provider", "createdAt");
