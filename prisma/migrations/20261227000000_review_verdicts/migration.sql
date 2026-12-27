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

-- Match JavaScript's multiline anchors and ASCII word boundary. Keep the final
-- matching line, including a plain PASS followed by other words.
WITH RECURSIVE parsed AS (
    SELECT c.*, replace(lower(m.label COLLATE "C"), ' ', '_') AS verdict
    FROM "Comment" c
    CROSS JOIN (VALUES ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) envelope(uuid_pattern)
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
      -- A generated skip starts with the schedule name, which can contain a newline.
      AND (c."targetType" <> 'task' OR c.content !~
          '^Schedule ".*": tick at [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} [(][^)]+[)] skipped, because this run is still active[.]$')
      AND NOT EXISTS (
          SELECT 1 FROM "ExternalInboundEvent" e WHERE e."commentUuids" @> ARRAY[c.uuid]
      )
      -- Failed deliveries may lack an activity. Read the first envelope before
      -- validating its identities or note separator, so quotes in the note cannot
      -- substitute their fields for those in the original header.
      AND NOT EXISTS (
          SELECT 1
          FROM regexp_match(c.content, (
              $pattern$(^Team review request — $pattern$
              || CASE WHEN c."targetType" = 'idea' THEN 'code' ELSE c."targetType" END
              || $pattern$, round [1-3]\nTarget: [^\n]+? \((?:.*?)\)\n(?:Review request ID: ([^\n]*)\n)?$pattern$
              || $pattern$Reviewer protocol: load your host's installed $pattern$
              || CASE WHEN c."targetType" = 'idea' THEN 'code' ELSE c."targetType" END
              || $pattern$-reviewer instructions\nReviewer: ([^\n]*)$pattern$
              || $pattern$\nExpected recipient on PASS / PASS WITH NOTES: (.*?)$pattern$
              || $pattern$\nExpected recipient on FAIL: ((?:.*?) \(agent $pattern$
              || trim(both '^$' from envelope.uuid_pattern)
              || $pattern$\), (?:the task developer|the product delegate|the orchestrator))(?=\n|$))$pattern$
          )) AS request(parts)
          CROSS JOIN LATERAL (VALUES (
              request.parts[1], request.parts[2], request.parts[3], request.parts[4], request.parts[5]
          )) fields(header, request_id, reviewer, pass_recipient, fail_recipient)
          CROSS JOIN LATERAL (VALUES (
              substring(fields.reviewer FROM $pattern$^@\[[^]]*\]\(agent:([^)]*)\)$$pattern$),
              substring(fields.pass_recipient FROM $pattern$^.* \(agent ([^\n)]*)\), the orchestrator$$pattern$),
              regexp_match(fields.fail_recipient, $pattern$^.* \(agent ([^\n)]*)\), ([^\n]+)$$pattern$)
          )) recipients(reviewer_uuid, pass_uuid, fail)
          WHERE c."authorType" = 'agent'
            AND starts_with(split_part(c.content, chr(10), 2), 'Target: ' || c."targetType" || ' ' || c."targetUuid" || ' (')
            AND (fields.request_id IS NULL OR fields.request_id ~ envelope.uuid_pattern)
            AND fields.header !~ $pattern$\nTeam review request — (code|task|proposal), round [1-3]\nTarget: $pattern$
            -- A review immediately after an earlier protocol line is outside the request.
            AND fields.header !~
                $pattern$\)\n(?:Review request ID: [^\n]*\n)?Reviewer protocol: load your host's installed (?:code|task|proposal)-reviewer instructions\n\nVERDICT: $pattern$
            AND (length(fields.header) = length(c.content) OR substr(c.content, length(fields.header) + 1, 2) = E'\n\n')
            AND recipients.reviewer_uuid <> c."authorUuid" AND recipients.reviewer_uuid ~ envelope.uuid_pattern
            AND recipients.pass_uuid ~ envelope.uuid_pattern AND recipients.fail[1] ~ envelope.uuid_pattern
            AND (recipients.fail[2] = CASE WHEN c."targetType" = 'task' THEN 'the task developer' ELSE 'the orchestrator' END
                OR (c."targetType" = 'proposal' AND recipients.fail[2] = 'the product delegate'))
      )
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
), legacy_reports AS (
    -- A legacy report activity lacks a comment UUID. An earlier identical
    -- comment by that actor could be the report, so suppress ambiguous matches.
    SELECT a."companyUuid", a."targetUuid", a."actorType", a."actorUuid", a.value->>'report' AS content,
        max(a."createdAt") AS "lastReportAt"
    FROM "Activity" a
    WHERE a."targetType" = 'task' AND a.action = 'comment_added' AND strpos(a.value->>'report', 'VERDICT: ') > 0
    GROUP BY a."companyUuid", a."targetUuid", a."actorType", a."actorUuid", a.value->>'report'
), candidates AS (
    SELECT p.*
    FROM parsed p
    WHERE NOT EXISTS (
        SELECT 1 FROM legacy_reports r
        WHERE p."targetType" = 'task' AND r."companyUuid" = p."companyUuid" AND r."targetUuid" = p."targetUuid"
          AND r."actorType" = p."authorType" AND r."actorUuid" = p."authorUuid"
          AND r.content = p.content AND p."createdAt" <= r."lastReportAt"
    )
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
    SELECT c.uuid AS "commentUuid", t."companyUuid", t.uuid AS "taskUuid", t."assigneeType", t."assigneeUuid", t."assignedAt", c."createdAt" AS "commentAt"
    FROM candidates c
    JOIN "Task" t ON t."companyUuid" = c."companyUuid" AND t.uuid = c."targetUuid"
    WHERE c."targetType" = 'task'

    UNION

    SELECT c.uuid, t."companyUuid", t.uuid, t."assigneeType", t."assigneeUuid", t."assignedAt", c."createdAt" AS "commentAt"
    FROM candidates c
    JOIN "Task" t ON t."companyUuid" = c."companyUuid" AND t."ideaUuid" = c."targetUuid"
    WHERE c."targetType" = 'idea' AND NOT t."isDesign" AND t.status <> 'closed'
      AND t."createdAt" <= c."createdAt"

    UNION

    SELECT c.uuid, t."companyUuid", t.uuid, t."assigneeType", t."assigneeUuid", t."assignedAt", c."createdAt" AS "commentAt"
    FROM candidates c
    JOIN idea_proposals p ON p."commentUuid" = c.uuid
    JOIN "Task" t ON t."companyUuid" = p."companyUuid" AND t."proposalUuid" = p."proposalUuid"
    WHERE c."targetType" = 'idea' AND NOT t."isDesign" AND t.status <> 'closed'
      AND t."createdAt" <= c."createdAt"
), task_owner_evidence AS (
    SELECT w."commentUuid", w."companyUuid", w."taskUuid", snapshot.source, snapshot.type, snapshot.uuid
    FROM work_tasks w
    LEFT JOIN LATERAL (
        SELECT a.id,
            CASE WHEN a.action <> 'released' THEN a.value->>'assigneeType' END AS type,
            CASE WHEN a.action <> 'released' THEN a.value->>'assigneeUuid' END AS uuid
        FROM "Activity" a
        WHERE a."companyUuid" = w."companyUuid" AND a."targetType" = 'task' AND a."targetUuid" = w."taskUuid"
          AND (a.action = 'released' OR (a.action IN ('assigned', 'handed_off') AND a.value ? 'assigneeUuid'))
          AND a."createdAt" <= w."commentAt"
        ORDER BY a."createdAt" DESC, a.id DESC
        LIMIT 1
    ) last_owner ON TRUE
    LEFT JOIN LATERAL (
        SELECT a.id,
            CASE WHEN a.action <> 'assigned' THEN a.value->>'previousAssigneeType' END AS type,
            CASE WHEN a.action <> 'assigned' THEN a.value->>'previousAssigneeUuid' END AS uuid
        FROM "Activity" a
        WHERE a."companyUuid" = w."companyUuid" AND a."targetType" = 'task' AND a."targetUuid" = w."taskUuid"
          AND a.action IN ('assigned', 'handed_off', 'released') AND a."createdAt" > w."commentAt"
        ORDER BY a."createdAt", a.id
        LIMIT 1
    ) next_owner ON TRUE
    -- Prefer a current assignment already in effect, then the last or next ownership event.
    -- A release or later claim can bound the timeline even without naming an owner.
    CROSS JOIN LATERAL (VALUES
        ('posting', CASE
            WHEN w."assignedAt" <= w."commentAt" THEN w."assigneeType"
            WHEN last_owner.id IS NOT NULL THEN last_owner.type
            WHEN next_owner.id IS NOT NULL THEN next_owner.type
            WHEN w."assignedAt" IS NULL THEN w."assigneeType" END,
        CASE
            WHEN w."assignedAt" <= w."commentAt" THEN w."assigneeUuid"
            WHEN last_owner.id IS NOT NULL THEN last_owner.uuid
            WHEN next_owner.id IS NOT NULL THEN next_owner.uuid
            WHEN w."assignedAt" IS NULL THEN w."assigneeUuid" END),
        ('before', last_owner.type, last_owner.uuid),
        ('after', next_owner.type, next_owner.uuid)
    ) snapshot(source, type, uuid)
    WHERE snapshot.source = 'posting'
        OR ((w."assignedAt" IS NULL OR w."assignedAt" > w."commentAt")
            AND last_owner.uuid IS NOT NULL AND next_owner.uuid IS NOT NULL)

    UNION ALL

    SELECT w."commentUuid", w."companyUuid", w."taskUuid", 'prior',
        a.value->>'previousAssigneeType', a.value->>'previousAssigneeUuid'
    FROM work_tasks w
    JOIN "Activity" a ON a."companyUuid" = w."companyUuid"
        AND a."targetType" = 'task' AND a."targetUuid" = w."taskUuid"
        AND a.action IN ('handed_off', 'released') AND a."createdAt" <= w."commentAt"
), normalized_owners AS (
    -- Apply the same live and retired pin evidence to every ownership snapshot.
    SELECT o."commentUuid", o."taskUuid", o.source,
        CASE WHEN agent.uuid IS NOT NULL THEN 'agent' ELSE o.type END AS type,
        coalesce(agent.uuid, o.uuid) AS uuid
    FROM task_owner_evidence o
    LEFT JOIN "AgentInstance" i ON o.type = 'agent_instance' AND i."companyUuid" = o."companyUuid" AND i.uuid = o.uuid
    LEFT JOIN LATERAL (
        SELECT evidence.uuid AS "agentUuid"
        FROM "Activity" a
        CROSS JOIN LATERAL (VALUES (coalesce(a.value->>'agentUuid',
            CASE WHEN a.action = 'assigned' AND a.value->>'assigneeType' = 'agent' THEN a.value->>'assigneeUuid' END
        ))) evidence(uuid)
        WHERE o.type = 'agent_instance' AND i.uuid IS NULL AND a."companyUuid" = o."companyUuid"
          AND evidence.uuid IS NOT NULL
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
    CROSS JOIN LATERAL (VALUES (coalesce(i."agentUuid", retired."agentUuid"))) agent(uuid)
), owner_conflicts AS (
    SELECT earlier."commentUuid", earlier."taskUuid"
    FROM normalized_owners earlier
    JOIN normalized_owners later USING ("commentUuid", "taskUuid")
    WHERE earlier.source = 'before' AND later.source = 'after'
        AND (earlier.type, earlier.uuid) IS DISTINCT FROM (later.type, later.uuid)
), authors AS (
    SELECT c.uuid AS "commentUuid", p."createdByType" AS type, p."createdByUuid" AS uuid
    FROM candidates c
    JOIN "Proposal" p ON p."companyUuid" = c."companyUuid" AND p.uuid = c."targetUuid"
    WHERE c."targetType" = 'proposal'

    UNION

    SELECT o."commentUuid", o.type, o.uuid
    FROM normalized_owners o
    WHERE o.source = 'prior' OR (o.source = 'posting' AND NOT EXISTS (
        SELECT 1 FROM owner_conflicts c
        WHERE c."commentUuid" = o."commentUuid" AND c."taskUuid" = o."taskUuid"
    ))
), author_snapshots AS (
    SELECT a."commentUuid", jsonb_agg(jsonb_build_object('type', a.type, 'uuid', a.uuid) ORDER BY a.type, a.uuid) AS authors,
        bool_or(a.type = c."authorType" AND a.uuid = c."authorUuid") AS is_self
    FROM authors a JOIN candidates c ON c.uuid = a."commentUuid"
    WHERE a.type IN ('agent', 'user') AND a.uuid <> ''
    GROUP BY a."commentUuid"
), ambiguous_reviews AS (
    SELECT DISTINCT "commentUuid" FROM owner_conflicts
)
INSERT INTO "ReviewVerdict" (
    "commentUuid", "companyUuid", "targetType", "targetUuid", "verdict",
    "startedByType", "startedByUuid", "requested", "authors", "relation", "reviewedVersion", "createdAt"
)
SELECT c.uuid, c."companyUuid", c."targetType", c."targetUuid", c.verdict,
    c."authorType", c."authorUuid", FALSE, COALESCE(snapshot.authors, '[]'::jsonb),
    CASE
        WHEN snapshot.is_self THEN 'self'
        WHEN snapshot.authors IS NULL OR uncertainty."commentUuid" IS NOT NULL THEN 'unknown'
        ELSE 'independent'
    END, version.uuid, c."createdAt"
FROM candidates c
LEFT JOIN author_snapshots snapshot ON snapshot."commentUuid" = c.uuid
LEFT JOIN ambiguous_reviews uncertainty ON uncertainty."commentUuid" = c.uuid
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
