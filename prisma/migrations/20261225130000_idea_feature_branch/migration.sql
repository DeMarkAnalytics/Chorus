ALTER TABLE "Project" ADD COLUMN "featureBranchPerIdea" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Idea"
  ADD COLUMN "useFeatureBranch" BOOLEAN,
  ADD COLUMN "useFeatureBranchSetByType" TEXT,
  ADD COLUMN "featureBranchAtStart" BOOLEAN;

-- Ideas that already have started work keep working without a feature branch.
-- A task has started when its status or its history says so, as in hasTaskStarted.
WITH started AS (
  SELECT t."ideaUuid", t."proposalUuid" FROM "Task" t
  WHERE NOT t."isDesign" AND (
    t."status" IN ('in_progress', 'to_verify', 'done')
    OR EXISTS (
      SELECT 1 FROM "Activity" a
      WHERE a."targetType" = 'task' AND a."targetUuid" = t."uuid" AND (
        a."action" IN ('execution_started', 'submitted', 'verified', 'completed')
        OR EXISTS (
          SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(a."value") = 'object' THEN a."value" ELSE '{}'::jsonb END) AS entry
          WHERE entry.key IN ('status', 'statusUpdated', 'from', 'to', 'oldStatus', 'newStatus')
            AND entry.value IN ('in_progress', 'to_verify', 'done')
        )
      )
    )
  )
)
UPDATE "Idea" SET "featureBranchAtStart" = false
WHERE "uuid" IN (
  SELECT a."targetUuid" FROM "Activity" a
  WHERE a."targetType" = 'idea' AND a."action" = 'execution_started'
  UNION
  SELECT s."ideaUuid" FROM started s WHERE s."ideaUuid" IS NOT NULL
  UNION
  SELECT i."uuid" FROM started s
  JOIN "Proposal" p ON p."uuid" = s."proposalUuid" AND p."inputType" = 'idea'
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(p."inputUuids") = 'array' THEN p."inputUuids" ELSE '[]'::jsonb END
  ) AS input("uuid")
  JOIN "Idea" i ON i."uuid" = input."uuid" AND i."projectUuid" = p."projectUuid"
);
