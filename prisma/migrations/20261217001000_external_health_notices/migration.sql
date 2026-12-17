ALTER TABLE "ExternalConnectionLock"
  ADD COLUMN "pendingHealthNotices" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
