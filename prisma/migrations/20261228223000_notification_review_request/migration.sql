-- NULL identifies rows from writers that predate structured notification metadata.
ALTER TABLE "Notification" ADD COLUMN "isReviewRequest" BOOLEAN;
