-- AlterTable
ALTER TABLE "Project" ADD COLUMN "sortOrder" INTEGER;

-- CreateIndex
CREATE INDEX "Project_companyUuid_groupUuid_sortOrder_idx" ON "Project"("companyUuid", "groupUuid", "sortOrder");
