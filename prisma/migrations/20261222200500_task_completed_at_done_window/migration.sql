ALTER TABLE "Project" ADD COLUMN "doneVisibleDays" INTEGER NOT NULL DEFAULT 7;
ALTER TABLE "Task" ADD COLUMN "completedAt" TIMESTAMP(3);

UPDATE "Task" SET "completedAt" = "updatedAt"
WHERE "status" IN ('done', 'closed') AND "completedAt" IS NULL;

CREATE INDEX "Task_projectUuid_status_completedAt_idx"
  ON "Task"("projectUuid", "status", "completedAt");
