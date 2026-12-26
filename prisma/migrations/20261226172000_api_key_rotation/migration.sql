ALTER TABLE "ApiKey" ADD COLUMN "graceUntil" TIMESTAMP(3);

CREATE TABLE "ApiKeyRotationAudit" (
  "uuid" TEXT NOT NULL,
  "companyUuid" TEXT NOT NULL,
  "agentUuid" TEXT NOT NULL,
  "oldKeyUuid" TEXT NOT NULL,
  "newKeyUuid" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApiKeyRotationAudit_pkey" PRIMARY KEY ("uuid")
);

CREATE INDEX "ApiKeyRotationAudit_companyUuid_createdAt_idx"
  ON "ApiKeyRotationAudit"("companyUuid", "createdAt");
