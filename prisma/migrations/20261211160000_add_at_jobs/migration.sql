-- CreateTable
CREATE TABLE "AtJob" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "runAt" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "assigneeUuid" TEXT NOT NULL,
    "template" JSONB NOT NULL,
    "lastError" TEXT,
    "createdByType" TEXT NOT NULL,
    "createdByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AtJob_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "AtJobClaim" (
    "uuid" TEXT NOT NULL,
    "atJobUuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AtJobClaim_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE INDEX "AtJob_state_enabled_runAt_idx" ON "AtJob"("state", "enabled", "runAt");

-- CreateIndex
CREATE INDEX "AtJob_companyUuid_projectUuid_idx" ON "AtJob"("companyUuid", "projectUuid");

-- CreateIndex
CREATE INDEX "AtJob_projectUuid_idx" ON "AtJob"("projectUuid");

-- CreateIndex
CREATE UNIQUE INDEX "AtJobClaim_atJobUuid_scheduledFor_key" ON "AtJobClaim"("atJobUuid", "scheduledFor");
