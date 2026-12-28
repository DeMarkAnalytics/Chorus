ALTER TABLE "Notification" ADD COLUMN "isReviewRequest" BOOLEAN NOT NULL DEFAULT false;

-- Match the first notification carrying each recorded request's envelope. Early offline
-- requests without an activity or a linked turn have no durable notification identity.
UPDATE "Notification" AS n
SET "isReviewRequest" = true
FROM (
  SELECT DISTINCT ON (a.uuid) candidate.uuid
  FROM "Activity" AS a
  JOIN "Notification" AS candidate
    ON candidate."companyUuid" = a."companyUuid"
    AND candidate."entityType" = a."targetType"
    AND candidate."entityUuid" = a."targetUuid"
    AND candidate."actorType" = a."actorType"
    AND candidate."actorUuid" = a."actorUuid"
    AND candidate."recipientUuid" = a.value->>'reviewerUuid'
    AND candidate."createdAt" >= a."createdAt"
  WHERE a.action = 'review_requested'
    AND a."targetType" = 'task'
    AND a.value->>'delivered' = 'false'
    AND candidate."recipientType" = 'agent'
    AND candidate.action = 'mentioned'
    AND starts_with(candidate.message,
      candidate."actorName" || ' mentioned you: "Team review request — task, round ' ||
      (a.value->>'round') || E'\nTarget: task ' || a."targetUuid" || ' (')
  ORDER BY a.uuid, candidate."createdAt", candidate.id
) AS matched
WHERE n.uuid = matched.uuid;
