ALTER TABLE "ExternalConversation" ADD COLUMN "partOf" TEXT;
CREATE INDEX "ExternalConversation_provider_channel_partOf_idx" ON "ExternalConversation"("provider", "channel", "partOf");

ALTER TABLE "ExternalConnectionLock"
  ADD COLUMN "unhealthySince" TIMESTAMP(3),
  ADD COLUMN "unhealthyReported" BOOLEAN NOT NULL DEFAULT false;
