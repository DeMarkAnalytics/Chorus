CREATE TABLE "ExternalAdminRelay" (
    "uuid" TEXT NOT NULL,
    "position" BIGSERIAL NOT NULL,
    "provider" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "commentUuid" TEXT NOT NULL,
    "agentUuid" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityUuid" TEXT NOT NULL,
    "userUuid" TEXT NOT NULL,
    "externalUser" TEXT NOT NULL,
    "legacyAlias" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAttemptAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "attemptedAt" TIMESTAMP(3),
    "channel" TEXT,
    "thread" TEXT,

    CONSTRAINT "ExternalAdminRelay_pkey" PRIMARY KEY ("uuid")
);

CREATE UNIQUE INDEX "ExternalAdminRelay_provider_commentUuid_userUuid_key" ON "ExternalAdminRelay"("provider", "commentUuid", "userUuid");
CREATE INDEX "ExternalAdminRelay_provider_nextAttemptAt_position_idx" ON "ExternalAdminRelay"("provider", "nextAttemptAt", "position");
CREATE INDEX "ExternalAdminRelay_stream_position_idx" ON "ExternalAdminRelay"("provider", "companyUuid", "userUuid", "agentUuid", "entityType", "entityUuid", "position");
