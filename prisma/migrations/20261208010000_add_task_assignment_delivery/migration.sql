ALTER TABLE "Task" ADD COLUMN "assignmentActivityUuid" TEXT;

CREATE TABLE "TaskAssignmentDelivery" (
    "activityUuid" TEXT NOT NULL,
    "assigneeType" TEXT NOT NULL,
    "assigneeUuid" TEXT NOT NULL,
    "notificationUuid" TEXT,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMP(3),
    CONSTRAINT "TaskAssignmentDelivery_pkey" PRIMARY KEY ("activityUuid")
);

CREATE INDEX "TaskAssignmentDelivery_deliveredAt_nextAttemptAt_activityUu_idx"
    ON "TaskAssignmentDelivery"("deliveredAt", "nextAttemptAt", "activityUuid");
