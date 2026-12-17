CREATE TABLE "ExternalPost" (
    "provider" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "ts" TEXT NOT NULL,
    "thread" TEXT,
    "companyUuid" TEXT NOT NULL,
    "agentUuid" TEXT NOT NULL,
    "entityType" TEXT,
    "entityUuid" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExternalPost_pkey" PRIMARY KEY ("provider", "channel", "ts")
);

CREATE TABLE "ExternalThreadSubscription" (
    "provider" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "thread" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "agentUuid" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityUuid" TEXT NOT NULL,
    "subscribedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExternalThreadSubscription_pkey" PRIMARY KEY ("provider", "channel", "thread", "agentUuid", "entityType", "entityUuid")
);

CREATE TABLE "ExternalUserIdentity" (
    "provider" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "userUuid" TEXT NOT NULL,
    "externalUser" TEXT NOT NULL,
    CONSTRAINT "ExternalUserIdentity_pkey" PRIMARY KEY ("provider", "companyUuid", "userUuid")
);

CREATE UNIQUE INDEX "ExternalUserIdentity_provider_companyUuid_externalUser_key"
ON "ExternalUserIdentity" ("provider", "companyUuid", "externalUser");
