ALTER TABLE "Task" ADD COLUMN "descriptionMentionRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Idea" ADD COLUMN "descriptionMentionRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Mention" ADD COLUMN "sourceDescriptionRevision" INTEGER,
    ADD COLUMN "sourceVisibleMicros" BIGINT;
ALTER TABLE "Comment" ADD COLUMN "visibleDescriptionRevision" INTEGER;
ALTER TABLE "Activity" ADD COLUMN "visibleDescriptionRevision" INTEGER;
