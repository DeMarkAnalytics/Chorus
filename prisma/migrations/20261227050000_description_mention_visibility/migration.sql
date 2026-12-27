ALTER TABLE "Task" ADD COLUMN "descriptionMentionRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Idea" ADD COLUMN "descriptionMentionRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Mention" ADD COLUMN "sourceDescriptionRevision" INTEGER,
    ADD COLUMN "sourceVisibleBy" TIMESTAMP(3);
ALTER TABLE "Comment" ADD COLUMN "visibleDescriptionRevision" INTEGER;
ALTER TABLE "Activity" ADD COLUMN "visibleDescriptionRevision" INTEGER;

-- A plain read sees the committed revision even when a newer edit holds the row
-- lock. Capture it in the same insert that stores the reaction.
CREATE FUNCTION capture_visible_description_revision() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."visibleDescriptionRevision" IS NULL THEN
        IF NEW."targetType" = 'task' THEN
            SELECT "descriptionMentionRevision" INTO NEW."visibleDescriptionRevision"
                FROM "Task" WHERE "uuid" = NEW."targetUuid" AND "companyUuid" = NEW."companyUuid";
        ELSIF NEW."targetType" = 'idea' THEN
            SELECT "descriptionMentionRevision" INTO NEW."visibleDescriptionRevision"
                FROM "Idea" WHERE "uuid" = NEW."targetUuid" AND "companyUuid" = NEW."companyUuid";
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER capture_comment_description_revision
BEFORE INSERT ON "Comment" FOR EACH ROW
WHEN (NEW."authorType" = 'user' AND NEW."targetType" IN ('task', 'idea'))
EXECUTE FUNCTION capture_visible_description_revision();

CREATE TRIGGER capture_activity_description_revision
BEFORE INSERT ON "Activity" FOR EACH ROW
WHEN (NEW."actorType" = 'user' AND NEW."targetType" IN ('task', 'idea') AND NEW."action" IN (
    'question_answer_recorded', 'approval_answered', 'elaboration_verified', 'execution_started'
))
EXECUTE FUNCTION capture_visible_description_revision();
