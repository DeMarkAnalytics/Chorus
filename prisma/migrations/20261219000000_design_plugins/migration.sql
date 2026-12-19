-- CreateTable
CREATE TABLE "DesignPluginConfig" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL,
    "updatedByUuid" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DesignPluginConfig_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "DesignCredential" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorUuid" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DesignCredential_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "DesignLink" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "proposalUuid" TEXT,
    "documentUuid" TEXT,
    "providerId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "url" TEXT,
    "title" TEXT,
    "createdByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesignLink_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "DesignSnapshot" (
    "uuid" TEXT NOT NULL,
    "linkUuid" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "imageMime" TEXT,
    "image" BYTEA,
    "tokens" JSONB,
    "code" TEXT,
    "error" TEXT,
    "createdByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesignSnapshot_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "DesignPluginConfig_companyUuid_providerId_key" ON "DesignPluginConfig"("companyUuid", "providerId");

-- CreateIndex
CREATE UNIQUE INDEX "DesignCredential_companyUuid_providerId_actorType_actorUuid_key" ON "DesignCredential"("companyUuid", "providerId", "actorType", "actorUuid");

-- CreateIndex
CREATE INDEX "DesignLink_companyUuid_idx" ON "DesignLink"("companyUuid");

-- CreateIndex
CREATE INDEX "DesignLink_proposalUuid_idx" ON "DesignLink"("proposalUuid");

-- CreateIndex
CREATE INDEX "DesignLink_documentUuid_idx" ON "DesignLink"("documentUuid");

-- CreateIndex
CREATE INDEX "DesignLink_projectUuid_idx" ON "DesignLink"("projectUuid");

-- CreateIndex
CREATE INDEX "DesignSnapshot_linkUuid_createdAt_idx" ON "DesignSnapshot"("linkUuid", "createdAt");

