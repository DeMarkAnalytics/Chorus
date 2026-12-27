BEGIN;

CREATE TABLE "ReviewVerdict" (
    "commentUuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetUuid" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "startedByType" TEXT NOT NULL,
    "startedByUuid" TEXT NOT NULL,
    "requested" BOOLEAN NOT NULL,
    "reviewRequestUuid" TEXT,
    "authors" JSONB NOT NULL,
    "relation" TEXT NOT NULL,
    "reviewedVersion" TEXT,
    "currentVersionOnFail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReviewVerdict_pkey" PRIMARY KEY ("commentUuid")
);

CREATE UNIQUE INDEX "ReviewVerdict_reviewRequestUuid_key"
    ON "ReviewVerdict"("reviewRequestUuid");
CREATE INDEX "ReviewVerdict_companyUuid_targetType_targetUuid_createdAt_idx"
    ON "ReviewVerdict"("companyUuid", "targetType", "targetUuid", "createdAt");

-- Old work-report activities lacked a comment UUID. Match each to one prior
-- comment, newest activity first, so duplicate reports cannot reuse a comment.
CREATE TEMP TABLE review_verdict_legacy_reports (uuid TEXT PRIMARY KEY) ON COMMIT DROP;
DO $$
DECLARE
    report record;
BEGIN
    FOR report IN
        SELECT a."companyUuid", a."targetUuid", a."actorType", a."actorUuid", a."createdAt", a.value->>'report' AS content
        FROM "Activity" a
        WHERE a."targetType" = 'task' AND a.action = 'comment_added' AND strpos(a.value->>'report', 'VERDICT: ') > 0
        ORDER BY a."createdAt" DESC, a.id DESC
    LOOP
        INSERT INTO review_verdict_legacy_reports
        SELECT c.uuid
        FROM "Comment" c
        WHERE c."companyUuid" = report."companyUuid" AND c."targetType" = 'task' AND c."targetUuid" = report."targetUuid"
          AND c."authorType" = report."actorType" AND c."authorUuid" = report."actorUuid"
          AND c.content = report.content AND c."createdAt" <= report."createdAt"
          AND NOT EXISTS (SELECT 1 FROM review_verdict_legacy_reports r WHERE r.uuid = c.uuid)
        ORDER BY c."createdAt" DESC, c.id DESC
        LIMIT 1;
    END LOOP;
END $$;

-- Match JavaScript's multiline anchors and ASCII word boundary. Keep the final
-- matching line, including a plain PASS followed by other words.
WITH RECURSIVE parsed AS (
    SELECT c.*, replace(lower(m.label COLLATE "C"), ' ', '_') AS verdict
    FROM "Comment" c
    CROSS JOIN LATERAL (
        SELECT match.parts[1] AS label
        FROM regexp_split_to_table(c.content, U&'[\000A\000D\2028\2029]')
            WITH ORDINALITY AS lines(line, position)
        CROSS JOIN LATERAL regexp_match(
            lines.line COLLATE "C",
            '^VERDICT: (PASS WITH NOTES|PASS|FAIL)(?![A-Za-z0-9_])'
        ) AS match(parts)
        WHERE match.parts IS NOT NULL
        ORDER BY lines.position DESC
        LIMIT 1
    ) m
    WHERE c."targetType" IN ('idea', 'proposal', 'task')
      AND strpos(c.content, 'VERDICT: ') > 0
      -- Schedule names can contain newlines, including a line that resembles a verdict.
      AND (c."targetType" <> 'task' OR c.content NOT LIKE '%: tick at % skipped, because this run is still active.')
      AND strpos(c.content, 'VERDICT: ') > 0
      AND NOT EXISTS (
          SELECT 1 FROM "ExternalInboundEvent" e WHERE e."commentUuids" @> ARRAY[c.uuid]
      )
      -- Failed request deliveries have no corresponding activity.
      AND c.content NOT LIKE E'Team review request — %, round %\nTarget: %\nReviewer protocol: %'
      AND NOT EXISTS (
          SELECT 1 FROM "Activity" a
          WHERE a."companyUuid" = c."companyUuid"
            AND a."targetType" = c."targetType"
            AND a."targetUuid" = c."targetUuid"
            AND (
                (a.action IN ('review_requested', 'handed_off') AND a.value->>'commentUuid' = c.uuid)
                -- Older in-progress releases stored a generated comment in the same transaction,
                -- but only the hand-off activity carried the comment UUID.
                OR (
                    a.action = 'released' AND a.value->>'from' = 'in_progress'
                    AND a."actorType" = c."authorType" AND a."actorUuid" = c."authorUuid"
                    AND a."createdAt" = c."createdAt"
                    AND c.content LIKE E'% released this task%. It is open again.\n\n**Reason:** %'
                )
            )
      )
), candidates AS (
    SELECT p.*
    FROM parsed p
    WHERE NOT EXISTS (SELECT 1 FROM review_verdict_legacy_reports r WHERE r.uuid = p.uuid)
), idea_proposals AS (
    SELECT c.uuid AS "commentUuid", p."companyUuid", p.uuid AS "proposalUuid"
    FROM candidates c
    JOIN "Proposal" p ON p."companyUuid" = c."companyUuid"
        AND p."inputType" = 'idea' AND p."inputUuids" @> jsonb_build_array(c."targetUuid")
    WHERE c."targetType" = 'idea'

    UNION

    SELECT origin."commentUuid", p."companyUuid", p.uuid
    FROM idea_proposals origin
    JOIN "Document" d ON d."companyUuid" = origin."companyUuid" AND d."proposalUuid" = origin."proposalUuid"
    JOIN "Proposal" p ON p."companyUuid" = origin."companyUuid"
        AND p."inputType" = 'document' AND p."inputUuids" @> jsonb_build_array(d.uuid)
), work_tasks AS (
    SELECT c.uuid AS "commentUuid", t."companyUuid", t.uuid AS "taskUuid", t."assigneeType", t."assigneeUuid", c."createdAt" AS "commentAt"
    FROM candidates c
    JOIN "Task" t ON t."companyUuid" = c."companyUuid" AND t.uuid = c."targetUuid"
    WHERE c."targetType" = 'task'

    UNION ALL

    SELECT c.uuid, t."companyUuid", t.uuid, t."assigneeType", t."assigneeUuid", c."createdAt" AS "commentAt"
    FROM candidates c
    JOIN "Task" t ON t."companyUuid" = c."companyUuid" AND t."ideaUuid" = c."targetUuid"
    WHERE c."targetType" = 'idea' AND NOT t."isDesign" AND t.status <> 'closed'
      AND t."createdAt" <= c."createdAt"

    UNION ALL

    SELECT c.uuid, t."companyUuid", t.uuid, t."assigneeType", t."assigneeUuid", c."createdAt" AS "commentAt"
    FROM candidates c
    JOIN idea_proposals p ON p."commentUuid" = c.uuid
    JOIN "Task" t ON t."companyUuid" = p."companyUuid" AND t."proposalUuid" = p."proposalUuid"
    WHERE c."targetType" = 'idea' AND NOT t."isDesign" AND t.status <> 'closed'
      AND t."createdAt" <= c."createdAt"
), task_owners AS (
    -- The next recorded owner change can identify who was assigned at posting.
    -- Where older transitions lack this history, fall back to today's assignee.
    SELECT w."commentUuid", w."companyUuid", w."taskUuid",
        CASE WHEN next_owner.id IS NULL THEN w."assigneeType" ELSE next_owner.value->>'previousAssigneeType' END AS type,
        CASE WHEN next_owner.id IS NULL THEN w."assigneeUuid" ELSE next_owner.value->>'previousAssigneeUuid' END AS uuid
    FROM work_tasks w
    LEFT JOIN LATERAL (
        SELECT a.id, a.value
        FROM "Activity" a
        WHERE a."companyUuid" = w."companyUuid" AND a."targetType" = 'task' AND a."targetUuid" = w."taskUuid"
          AND a.action IN ('handed_off', 'released') AND a.value ? 'previousAssigneeType'
          AND a."createdAt" > w."commentAt"
        ORDER BY a."createdAt", a.id
        LIMIT 1
    ) next_owner ON TRUE

    UNION ALL

    SELECT w."commentUuid", w."companyUuid", w."taskUuid",
        a.value->>'previousAssigneeType', a.value->>'previousAssigneeUuid'
    FROM work_tasks w
    JOIN "Activity" a ON a."companyUuid" = w."companyUuid"
        AND a."targetType" = 'task' AND a."targetUuid" = w."taskUuid"
        AND a.action IN ('handed_off', 'released') AND a."createdAt" <= w."commentAt"
), authors AS (
    SELECT c.uuid AS "commentUuid", p."createdByType" AS type, p."createdByUuid" AS uuid
    FROM candidates c
    JOIN "Proposal" p ON p."companyUuid" = c."companyUuid" AND p.uuid = c."targetUuid"
    WHERE c."targetType" = 'proposal'

    UNION

    SELECT o."commentUuid",
        CASE WHEN o.type = 'agent_instance' THEN 'agent' ELSE o.type END,
        CASE WHEN o.type = 'agent_instance' THEN COALESCE(i."agentUuid", retired."agentUuid") ELSE o.uuid END
    FROM task_owners o
    LEFT JOIN "AgentInstance" i ON o.type = 'agent_instance' AND i."companyUuid" = o."companyUuid" AND i.uuid = o.uuid
    LEFT JOIN LATERAL (
        SELECT a.value->>'agentUuid' AS "agentUuid"
        FROM "Activity" a
        WHERE o.type = 'agent_instance' AND i.uuid IS NULL AND a."companyUuid" = o."companyUuid"
          AND a.value->>'agentUuid' IS NOT NULL
          AND (
            (a."targetType" = 'agent_instance' AND a."targetUuid" = o.uuid AND a.action = 'deleted')
            OR (a."targetType" = 'task' AND a."targetUuid" = o."taskUuid" AND (
                (a.action = 'assigned' AND a.value->>'instanceUuid' = o.uuid)
                OR (a.action = 'handed_off' AND a.value->>'assigneeType' = 'agent_instance'
                    AND a.value->>'assigneeUuid' = o.uuid)
            ))
          )
        ORDER BY a.id DESC
        LIMIT 1
    ) retired ON TRUE
), author_snapshots AS (
    SELECT a."commentUuid", jsonb_agg(jsonb_build_object('type', a.type, 'uuid', a.uuid) ORDER BY a.type, a.uuid) AS authors,
        bool_or(a.type = c."authorType" AND a.uuid = c."authorUuid") AS is_self
    FROM authors a JOIN candidates c ON c.uuid = a."commentUuid"
    WHERE a.type IN ('agent', 'user') AND a.uuid <> ''
    GROUP BY a."commentUuid"
)
INSERT INTO "ReviewVerdict" (
    "commentUuid", "companyUuid", "targetType", "targetUuid", "verdict",
    "startedByType", "startedByUuid", "requested", "authors", "relation", "reviewedVersion", "createdAt"
)
SELECT c.uuid, c."companyUuid", c."targetType", c."targetUuid", c.verdict,
    c."authorType", c."authorUuid", FALSE, COALESCE(snapshot.authors, '[]'::jsonb),
    CASE
        WHEN snapshot.authors IS NULL THEN 'unknown'
        WHEN snapshot.is_self THEN 'self'
        ELSE 'independent'
    END, version.uuid, c."createdAt"
FROM candidates c
LEFT JOIN author_snapshots snapshot ON snapshot."commentUuid" = c.uuid
LEFT JOIN LATERAL (
    SELECT a.uuid
    FROM "Activity" a
    WHERE c."targetType" = 'task' AND a."targetType" = 'task'
      AND a."companyUuid" = c."companyUuid" AND a."targetUuid" = c."targetUuid"
      AND a.action = 'execution_started' AND a.value->>'to' = 'to_verify'
      AND a.value->>'from' <> 'to_verify' AND a."createdAt" <= c."createdAt"
    ORDER BY a."createdAt" DESC, a.id DESC
    LIMIT 1
) version ON TRUE;

-- Match each agent's comments to unanswered requests in delivery order.
DO $$
DECLARE
    verdict_row record;
BEGIN
    FOR verdict_row IN
        SELECT v.*
        FROM "ReviewVerdict" v
        JOIN "Comment" c ON c.uuid = v."commentUuid"
        WHERE v."startedByType" = 'agent'
        ORDER BY v."createdAt", c.id
    LOOP
        UPDATE "ReviewVerdict" v
        SET requested = TRUE, "reviewRequestUuid" = request.uuid,
            "reviewedVersion" = CASE WHEN verdict_row."targetType" = 'task' THEN version.uuid ELSE v."reviewedVersion" END,
            "currentVersionOnFail" = CASE
                WHEN v.verdict = 'fail' AND verdict_row."targetType" = 'task' AND v."reviewedVersion" IS DISTINCT FROM version.uuid
                THEN v."reviewedVersion"
            END
        FROM (
            SELECT a.uuid, COALESCE(turn."createdAt", a."createdAt") AS "deliveredAt"
            FROM "Activity" a
            LEFT JOIN "DaemonSessionTurn" turn ON turn.uuid = a.value->>'turnUuid'
            WHERE a."companyUuid" = verdict_row."companyUuid"
              AND a."targetType" = verdict_row."targetType" AND a."targetUuid" = verdict_row."targetUuid"
              AND a.action = 'review_requested' AND a.value->>'reviewerUuid' = verdict_row."startedByUuid"
              AND a.value->>'delivered' IS DISTINCT FROM 'false'
              AND COALESCE(turn."createdAt", a."createdAt") <= verdict_row."createdAt"
              AND NOT EXISTS (SELECT 1 FROM "ReviewVerdict" used WHERE used."reviewRequestUuid" = a.uuid)
            ORDER BY COALESCE(turn."createdAt", a."createdAt"), a.id
            LIMIT 1
        ) request
        LEFT JOIN LATERAL (
            -- A matched request covers its delivery-time submission. If a task was
            -- resubmitted while it was in review, its late PASS must not cover the new work.
            SELECT a.uuid FROM "Activity" a
            WHERE verdict_row."targetType" = 'task' AND a."targetType" = 'task'
              AND a."companyUuid" = verdict_row."companyUuid" AND a."targetUuid" = verdict_row."targetUuid"
              AND a.action = 'execution_started' AND a.value->>'to' = 'to_verify'
              AND a.value->>'from' <> 'to_verify' AND a."createdAt" <= request."deliveredAt"
            ORDER BY a."createdAt" DESC, a.id DESC
            LIMIT 1
        ) version ON TRUE
        WHERE v."commentUuid" = verdict_row."commentUuid";
    END LOOP;
END $$;

COMMIT;
