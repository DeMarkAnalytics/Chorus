ALTER TABLE "Task"
  ADD COLUMN "blockedReason" TEXT,
  ADD COLUMN "blockedAt" TIMESTAMP(3),
  ADD COLUMN "blockedByType" TEXT,
  ADD COLUMN "blockedByUuid" TEXT,
  ADD COLUMN "blockedWaitingType" TEXT,
  ADD COLUMN "blockedWaitingUuid" TEXT,
  ADD COLUMN "blockedUntil" TIMESTAMP(3);

CREATE INDEX "Task_blockedUntil_idx" ON "Task"("blockedUntil");
