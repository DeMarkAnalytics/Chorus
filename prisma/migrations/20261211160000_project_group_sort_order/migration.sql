-- AlterTable
ALTER TABLE "ProjectGroup" ADD COLUMN "sortOrder" INTEGER;

-- CreateIndex
CREATE INDEX "ProjectGroup_companyUuid_sortOrder_idx" ON "ProjectGroup"("companyUuid", "sortOrder");
