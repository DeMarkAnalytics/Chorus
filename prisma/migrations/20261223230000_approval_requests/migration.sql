-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "approvalRequestUuid" TEXT;

-- AlterTable
ALTER TABLE "NotificationPreference" ADD COLUMN     "approvalRequested" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "ApprovalRequest" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetUuid" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "details" TEXT,
    "options" JSONB NOT NULL,
    "recommendedOptionId" TEXT,
    "links" JSONB,
    "reference" TEXT,
    "addressees" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdByUuid" TEXT NOT NULL,
    "selectedOptionId" TEXT,
    "note" TEXT,
    "answeredByUuid" TEXT,
    "answeredAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalUserNotice" (
    "uuid" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "userUuid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "refKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAttemptAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "attemptedAt" TIMESTAMP(3),
    "channel" TEXT,
    "ts" TEXT,

    CONSTRAINT "ExternalUserNotice_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalRequest_uuid_key" ON "ApprovalRequest"("uuid");

-- CreateIndex
CREATE INDEX "ApprovalRequest_companyUuid_status_idx" ON "ApprovalRequest"("companyUuid", "status");

-- CreateIndex
CREATE INDEX "ApprovalRequest_targetType_targetUuid_idx" ON "ApprovalRequest"("targetType", "targetUuid");

-- CreateIndex
CREATE INDEX "ExternalUserNotice_provider_nextAttemptAt_idx" ON "ExternalUserNotice"("provider", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "ExternalUserNotice_provider_channel_ts_idx" ON "ExternalUserNotice"("provider", "channel", "ts");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalUserNotice_provider_kind_refKey_userUuid_key" ON "ExternalUserNotice"("provider", "kind", "refKey", "userUuid");
