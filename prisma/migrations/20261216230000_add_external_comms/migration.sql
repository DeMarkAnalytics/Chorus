CREATE TABLE "ExternalConnectionLock" (
    "provider" TEXT NOT NULL,
    CONSTRAINT "ExternalConnectionLock_pkey" PRIMARY KEY ("provider")
);

INSERT INTO "ExternalConnectionLock" ("provider") VALUES ('slack');

CREATE TABLE "ExternalInboundEvent" (
    "provider" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "ts" TEXT NOT NULL,
    "thread" TEXT NOT NULL DEFAULT '',
    "message" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "originalAt" TIMESTAMP(3) NOT NULL,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ExternalInboundEvent_pkey" PRIMARY KEY ("provider", "channel", "ts")
);

CREATE INDEX "ExternalInboundEvent_provider_status_channel_thread_origina_idx"
ON "ExternalInboundEvent" ("provider", "status", "channel", "thread", "originalAt", "ts");

CREATE TABLE "ExternalConversation" (
    "provider" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "thread" TEXT NOT NULL DEFAULT '',
    "subscribedAt" TIMESTAMP(3),
    "lastActivityAt" TIMESTAMP(3),
    "lastProcessedTs" TEXT,
    "lastProcessedAt" TIMESTAMP(3),
    "backfilledThroughTs" TEXT,
    CONSTRAINT "ExternalConversation_pkey" PRIMARY KEY ("provider", "channel", "thread")
);

CREATE INDEX "ExternalConversation_provider_subscribedAt_lastActivityAt_idx"
ON "ExternalConversation" ("provider", "subscribedAt", "lastActivityAt");
