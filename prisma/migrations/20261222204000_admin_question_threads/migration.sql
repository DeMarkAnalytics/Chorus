ALTER TABLE "ExternalInboundEvent" ADD COLUMN "commentUuids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "ExternalInboundEvent_commentUuids_idx" ON "ExternalInboundEvent" USING GIN ("commentUuids");

ALTER TABLE "ExternalAdminThread" ADD COLUMN "questionTs" TEXT, ADD COLUMN "externalUser" TEXT;
CREATE INDEX "ExternalAdminThread_recipient_idx" ON "ExternalAdminThread"
    ("provider", "companyUuid", "externalUser", "agentUuid", "entityType", "entityUuid");

ALTER TABLE "ExternalAdminRelay" ADD COLUMN "questionTs" TEXT;
