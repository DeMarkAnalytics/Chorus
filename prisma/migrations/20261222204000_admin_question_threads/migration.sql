ALTER TABLE "ExternalInboundEvent" ADD COLUMN "commentUuids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "ExternalInboundEvent_commentUuids_idx" ON "ExternalInboundEvent" USING GIN ("commentUuids");

ALTER TABLE "ExternalAdminThread" ADD COLUMN "questionTs" TEXT, ADD COLUMN "externalUser" TEXT;
CREATE INDEX "ExternalAdminThread_recipient_idx" ON "ExternalAdminThread"
    ("provider", "companyUuid", "externalUser", "agentUuid", "entityType", "entityUuid");

ALTER TABLE "ExternalAdminRelay" ADD COLUMN "questionTs" TEXT;

-- Older admin threads were opened by relays. Reuse only unambiguous DM mappings.
UPDATE "ExternalAdminThread" AS t SET "externalUser" = dm.recipient
FROM (
    SELECT "provider", "companyUuid", "channel", MIN("externalUser") AS recipient
    FROM "ExternalAdminRelay"
    WHERE "channel" IS NOT NULL AND "attemptedAt" IS NOT NULL AND "nextAttemptAt" IS NULL
    GROUP BY "provider", "companyUuid", "channel"
    HAVING COUNT(DISTINCT "externalUser") = 1
) AS dm
WHERE t."provider" = dm."provider" AND t."companyUuid" = dm."companyUuid" AND t."channel" = dm."channel";
