-- AlterTable
ALTER TABLE "IdeaBranch" ADD COLUMN     "approvedSha" TEXT,
ADD COLUMN     "changesRequested" BOOLEAN,
ADD COLUMN     "checksError" TEXT,
ADD COLUMN     "checksFailed" JSONB,
ADD COLUMN     "checksReadAt" TIMESTAMP(3),
ADD COLUMN     "checksSha" TEXT,
ADD COLUMN     "checksState" TEXT,
ADD COLUMN     "hasConflict" BOOLEAN,
ADD COLUMN     "reviews" JSONB;

-- AlterTable
ALTER TABLE "GitHostConnection" ADD COLUMN     "missingPermissions" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "GitHostEnvironmentState" ADD COLUMN     "missingPermissions" TEXT[] DEFAULT ARRAY[]::TEXT[];
