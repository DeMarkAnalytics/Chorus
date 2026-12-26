ALTER TABLE "Idea"
  ADD COLUMN "featureBranchName" TEXT,
  ADD COLUMN "featureBranchNameSetByType" TEXT,
  ADD COLUMN "featureBranchNameFixed" BOOLEAN NOT NULL DEFAULT false;

-- Work on these ideas has started, so their name must not follow the title any more. This is the suggestion without the title.
UPDATE "Idea" SET "featureBranchName" = 'idea/' || left("uuid", 8), "featureBranchNameFixed" = true
WHERE "featureBranchAtStart" IS NOT NULL;
