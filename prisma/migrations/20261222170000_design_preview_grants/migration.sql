ALTER TABLE "DesignLink"
  ADD COLUMN "embedGrant" TEXT,
  ADD COLUMN "embedGrantExpiresAt" TIMESTAMP(3),
  ADD COLUMN "embedGrantClaimedAt" TIMESTAMP(3);

ALTER TABLE "DesignSnapshot"
  ADD COLUMN "sourceRevision" TEXT,
  ADD COLUMN "sourceSavedAt" TIMESTAMP(3);
