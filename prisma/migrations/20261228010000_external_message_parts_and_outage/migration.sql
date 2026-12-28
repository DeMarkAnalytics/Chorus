ALTER TABLE "ExternalConversation" ADD COLUMN "partOf" TEXT;
CREATE INDEX "ExternalConversation_provider_channel_partOf_idx" ON "ExternalConversation"("provider", "channel", "partOf");
