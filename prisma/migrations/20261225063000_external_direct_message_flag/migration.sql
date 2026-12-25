-- Slack events stored before the adapter recorded whether a message is a direct message.
UPDATE "ExternalInboundEvent"
SET "message" = jsonb_set("message", '{directMessage}', to_jsonb("channel" LIKE 'D%'))
WHERE "provider" = 'slack' AND "message"->'directMessage' IS NULL;
