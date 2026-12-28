ALTER TABLE "Notification" ADD COLUMN "isReviewRequest" BOOLEAN NOT NULL DEFAULT false;

-- Old offline reviews have no durable link to a turn or request. Treat the canonical
-- review envelope as read-only even when it might be a manually copied review.
WITH legacy_mentions AS (
  SELECT uuid, "entityUuid",
    substr(message, char_length("actorName" || ' mentioned you: "') + 1) AS snippet
  FROM "Notification"
  WHERE "recipientType" = 'agent'
    AND "actorType" = 'agent'
    AND "entityType" = 'task'
    AND action = 'mentioned'
    AND starts_with(message, "actorName" || ' mentioned you: "Team review request — task, round ')
)
UPDATE "Notification" AS n
SET "isReviewRequest" = true
FROM legacy_mentions AS mention
WHERE n.uuid = mention.uuid
  AND split_part(mention.snippet, E'\n', 1) ~ '^Team review request — task, round [0-9]+$'
  AND starts_with(split_part(mention.snippet, E'\n', 2), 'Target: task ' || mention."entityUuid" || ' (');
