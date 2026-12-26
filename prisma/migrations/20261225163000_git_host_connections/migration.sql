-- CreateTable
CREATE TABLE "GitHostConnection" (
    "companyUuid" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "accountLogin" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedByUuid" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitHostConnection_pkey" PRIMARY KEY ("companyUuid", "hostId")
);
