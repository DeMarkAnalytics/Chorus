ALTER TABLE "ExternalConnectionLock"
    ADD COLUMN "inboundState" TEXT,
    ADD COLUMN "inboundConnected" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "inboundUpdatedAt" TIMESTAMP(3),
    ADD COLUMN "lastInboundAt" TIMESTAMP(3),
    ADD COLUMN "socketErrorCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "lastRebuildAt" TIMESTAMP(3),
    ADD COLUMN "outboundOk" BOOLEAN,
    ADD COLUMN "lastOutboundAt" TIMESTAMP(3);
