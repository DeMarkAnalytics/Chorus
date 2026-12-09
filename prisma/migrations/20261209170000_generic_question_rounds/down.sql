-- Dev rollback for migration.sql; Prisma never runs this file. Lossy: validated/needs_followup
-- rounds come back as answered, and resolved/withdrawn ones as answered or pending_answers.
-- Refuses if any non-Idea round exists, since the old table cannot hold it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "QuestionRound" WHERE "targetType" <> 'idea') THEN
    RAISE EXCEPTION 'non-idea question rounds exist; rollback would lose them';
  END IF;
END $$;

ALTER TABLE "NotificationPreference" DROP COLUMN "questionsRequested", DROP COLUMN "questionsAnswered";

UPDATE "QuestionRound" r SET "status" = CASE
    WHEN EXISTS (SELECT 1 FROM "Question" q WHERE q."roundUuid" = r."uuid" AND q."required" AND q."answeredAt" IS NULL)
    THEN 'pending_answers' ELSE 'answered' END
  WHERE "status" IN ('resolved', 'withdrawn');

ALTER TABLE "QuestionRound"
  DROP COLUMN "addressees",
  DROP COLUMN "resolvedAt",
  DROP COLUMN "resolvedByUuid",
  DROP COLUMN "withdrawnAt";

DROP INDEX "QuestionRound_targetType_targetUuid_roundNumber_key";
ALTER TABLE "QuestionRound" DROP COLUMN "targetType";
ALTER TABLE "QuestionRound" RENAME COLUMN "targetUuid" TO "ideaUuid";
CREATE INDEX "ElaborationRound_ideaUuid_idx" ON "QuestionRound"("ideaUuid");

ALTER INDEX "Question_roundUuid_questionId_key" RENAME TO "ElaborationQuestion_roundUuid_questionId_key";
ALTER INDEX "Question_roundUuid_idx" RENAME TO "ElaborationQuestion_roundUuid_idx";
ALTER INDEX "Question_uuid_key" RENAME TO "ElaborationQuestion_uuid_key";
ALTER SEQUENCE "Question_id_seq" RENAME TO "ElaborationQuestion_id_seq";
ALTER TABLE "Question" RENAME CONSTRAINT "Question_pkey" TO "ElaborationQuestion_pkey";
ALTER TABLE "Question" RENAME TO "ElaborationQuestion";

ALTER INDEX "QuestionRound_companyUuid_idx" RENAME TO "ElaborationRound_companyUuid_idx";
ALTER INDEX "QuestionRound_uuid_key" RENAME TO "ElaborationRound_uuid_key";
ALTER SEQUENCE "QuestionRound_id_seq" RENAME TO "ElaborationRound_id_seq";
ALTER TABLE "QuestionRound" RENAME CONSTRAINT "QuestionRound_pkey" TO "ElaborationRound_pkey";
ALTER TABLE "QuestionRound" RENAME TO "ElaborationRound";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261209170000_generic_question_rounds';
