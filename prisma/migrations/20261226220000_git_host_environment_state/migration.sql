-- CreateTable
CREATE TABLE "GitHostEnvironmentState" (
    "companyUuid" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "accountLogin" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastError" TEXT,
    "pausedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitHostEnvironmentState_pkey" PRIMARY KEY ("companyUuid", "hostId")
);
