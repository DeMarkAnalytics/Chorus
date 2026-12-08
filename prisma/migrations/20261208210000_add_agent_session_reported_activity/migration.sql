-- AlterTable
ALTER TABLE "AgentSession" ADD COLUMN     "reportedActivity" TEXT,
ADD COLUMN     "reportedActivityAt" TIMESTAMP(3),
ADD COLUMN     "reportedActivityReason" TEXT,
ADD COLUMN     "reportedWaitingOn" TEXT;
