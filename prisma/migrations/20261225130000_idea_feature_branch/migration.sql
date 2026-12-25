ALTER TABLE "Project" ADD COLUMN "featureBranchPerIdea" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Idea"
  ADD COLUMN "useFeatureBranch" BOOLEAN,
  ADD COLUMN "useFeatureBranchSetByType" TEXT,
  ADD COLUMN "featureBranchAtStart" BOOLEAN;

-- Ideas that already have started work keep working without a feature branch.
UPDATE "Idea" SET "featureBranchAtStart" = false
WHERE "uuid" IN (
  SELECT a."targetUuid" FROM "Activity" a
  WHERE a."targetType" = 'idea' AND a."action" = 'execution_started'
  UNION
  SELECT t."ideaUuid" FROM "Task" t
  WHERE t."ideaUuid" IS NOT NULL AND NOT t."isDesign" AND t."status" IN ('in_progress', 'to_verify', 'done')
  UNION
  SELECT i."uuid" FROM "Task" t
  JOIN "Proposal" p ON p."uuid" = t."proposalUuid" AND p."inputType" = 'idea'
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(p."inputUuids") = 'array' THEN p."inputUuids" ELSE '[]'::jsonb END
  ) AS input("uuid")
  JOIN "Idea" i ON i."uuid" = input."uuid" AND i."projectUuid" = p."projectUuid"
  WHERE NOT t."isDesign" AND t."status" IN ('in_progress', 'to_verify', 'done')
);
