-- AlterTable
ALTER TABLE "Proposal" ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedDesigns" JSONB;
