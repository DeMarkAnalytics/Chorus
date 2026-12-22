-- CreateTable
CREATE TABLE "ExternalProviderConfig" (
    "provider" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "values" JSONB NOT NULL,
    "secrets" JSONB NOT NULL,
    "updatedByUuid" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalProviderConfig_pkey" PRIMARY KEY ("provider")
);
