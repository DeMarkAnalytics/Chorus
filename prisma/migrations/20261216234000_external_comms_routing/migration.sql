ALTER TABLE "Agent" ADD COLUMN "builtInKind" TEXT;
CREATE UNIQUE INDEX "Agent_companyUuid_builtInKind_key" ON "Agent" ("companyUuid", "builtInKind");

INSERT INTO "Agent" ("uuid", "companyUuid", "name", "roles", "builtInKind")
SELECT gen_random_uuid()::text, "uuid", 'External comms', ARRAY[]::text[], 'external_comms'
FROM "Company";

CREATE TABLE "ExternalAdminThread" (
    "provider" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "agentUuid" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityUuid" TEXT NOT NULL,
    "thread" TEXT NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ExternalAdminThread_pkey" PRIMARY KEY ("provider", "channel", "companyUuid", "agentUuid", "entityType", "entityUuid")
);

ALTER TABLE "ExternalInboundEvent"
    ADD COLUMN "feedbackText" TEXT,
    ADD COLUMN "feedbackThread" TEXT,
    ADD COLUMN "feedbackRetryAt" TIMESTAMP(3);

CREATE INDEX "ExternalInboundEvent_provider_feedbackRetryAt_idx"
ON "ExternalInboundEvent" ("provider", "feedbackRetryAt");
