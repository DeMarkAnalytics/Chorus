-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "taskSetUuid" TEXT;

-- AlterTable
ALTER TABLE "Proposal" ADD COLUMN     "taskSetDrafts" JSONB;

-- AlterTable
ALTER TABLE "IdeaBranch" ADD COLUMN     "closedNotifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "TaskSet" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "proposalUuid" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "plannedTaskUuids" JSONB,
    "approvalRequestUuid" TEXT,
    "openNotifiedAt" TIMESTAMP(3),
    "allowedByUuid" TEXT,
    "allowedReason" TEXT,
    "allowedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskSet_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE UNIQUE INDEX "TaskSet_approvalRequestUuid_key" ON "TaskSet"("approvalRequestUuid");

-- CreateIndex
CREATE INDEX "TaskSet_proposalUuid_idx" ON "TaskSet"("proposalUuid");

-- CreateIndex
CREATE INDEX "Task_taskSetUuid_idx" ON "Task"("taskSetUuid");

