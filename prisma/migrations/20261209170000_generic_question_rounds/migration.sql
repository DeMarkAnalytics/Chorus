-- Generic question rounds (Chorus task 04ab8079). Tables and columns are renamed,
-- never dropped, so ids, UUIDs, round numbers and answers survive. Rollback: down.sql.

-- Rename tables, their keys, indexes and id sequences.
ALTER TABLE "ElaborationRound" RENAME TO "QuestionRound";
ALTER TABLE "QuestionRound" RENAME CONSTRAINT "ElaborationRound_pkey" TO "QuestionRound_pkey";
ALTER SEQUENCE "ElaborationRound_id_seq" RENAME TO "QuestionRound_id_seq";
ALTER INDEX "ElaborationRound_uuid_key" RENAME TO "QuestionRound_uuid_key";
ALTER INDEX "ElaborationRound_companyUuid_idx" RENAME TO "QuestionRound_companyUuid_idx";

ALTER TABLE "ElaborationQuestion" RENAME TO "Question";
ALTER TABLE "Question" RENAME CONSTRAINT "ElaborationQuestion_pkey" TO "Question_pkey";
ALTER SEQUENCE "ElaborationQuestion_id_seq" RENAME TO "Question_id_seq";
ALTER INDEX "ElaborationQuestion_uuid_key" RENAME TO "Question_uuid_key";
ALTER INDEX "ElaborationQuestion_roundUuid_idx" RENAME TO "Question_roundUuid_idx";
ALTER INDEX "ElaborationQuestion_roundUuid_questionId_key" RENAME TO "Question_roundUuid_questionId_key";

-- Rekey rounds by (targetType, targetUuid); every existing row is an Idea round.
ALTER TABLE "QuestionRound" RENAME COLUMN "ideaUuid" TO "targetUuid";
ALTER TABLE "QuestionRound" ADD COLUMN "targetType" TEXT NOT NULL DEFAULT 'idea';
ALTER TABLE "QuestionRound" ALTER COLUMN "targetType" DROP DEFAULT;
DROP INDEX "ElaborationRound_ideaUuid_idx";
CREATE UNIQUE INDEX "QuestionRound_targetType_targetUuid_roundNumber_key" ON "QuestionRound"("targetType", "targetUuid", "roundNumber");

-- New round lifecycle columns.
ALTER TABLE "QuestionRound"
  ADD COLUMN "addressees" JSONB,
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "resolvedByUuid" TEXT,
  ADD COLUMN "withdrawnAt" TIMESTAMP(3);

-- Status mapping (tech design "Migration status mapping for Idea rows"). A
-- non-appended pending round on a resolved Idea was abandoned by a skip.
UPDATE "QuestionRound" AS r
SET "status" = 'resolved', "resolvedAt" = CURRENT_TIMESTAMP
FROM "Idea" AS i
WHERE r."targetType" = 'idea'
  AND i."uuid" = r."targetUuid"
  AND i."elaborationStatus" = 'resolved'
  AND (r."status" IN ('answered', 'validated', 'needs_followup')
       OR (r."status" = 'pending_answers' AND NOT r."isAppended"));

UPDATE "QuestionRound"
SET "status" = 'answered'
WHERE "targetType" = 'idea'
  AND "status" IN ('validated', 'needs_followup');

-- Notification preference toggles for the generic rounds.
ALTER TABLE "NotificationPreference"
  ADD COLUMN "questionsRequested" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "questionsAnswered" BOOLEAN NOT NULL DEFAULT true;
