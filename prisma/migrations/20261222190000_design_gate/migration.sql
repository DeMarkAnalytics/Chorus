ALTER TABLE "Project"
  ADD COLUMN "requireDesign" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "designerAgentUuid" TEXT;

ALTER TABLE "Idea"
  ADD COLUMN "includesUi" BOOLEAN,
  ADD COLUMN "includesUiSetByType" TEXT;

ALTER TABLE "Task" ADD COLUMN "isDesign" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Proposal"
  ADD COLUMN "designWaivedByUuid" TEXT,
  ADD COLUMN "designWaivedAt" TIMESTAMP(3),
  ADD COLUMN "designWaiverReason" TEXT;
