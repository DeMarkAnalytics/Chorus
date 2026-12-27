import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseVerdict } from "../review-verdict";

const MIGRATION = "20261227000000_review_verdicts";
const requestReviewer = "9935e484-519c-4896-96fe-ed2401f1dbd8";
const requestCoordinator = "35c5d088-c8af-431b-bad8-4609cf5b93d2";
const requestProducer = "b77df785-0498-4653-8c5f-5dbbc8421f57";
const MIGRATIONS = "prisma/migrations";
const CREATED = "2026-12-24 10:00:00";
const cases = [
  { content: "VERDICT: PASS", verdict: "pass" },
  { content: "Preamble\r\nVERDICT: PASS WITH NOTES (one note)", verdict: "pass_with_notes" },
  { content: "VERDICT: PASS WITH NOTES\rVERDICT: FAIL!", verdict: "fail" },
  { content: "VERDICT: FAIL\u2028VERDICT: PASS\u2029> VERDICT: FAIL", verdict: "pass" },
  { content: "VERDICT: FAIL\nVERDICT: PASSING", verdict: "fail" },
  { content: "VERDICT: PASS WITH NOTES_more", verdict: "pass" },
  { content: "VERDICT: FAILé", verdict: "fail" },
  { content: "> VERDICT: FAIL\n\tVERDICT: PASS\n- VERDICT: FAIL", verdict: null },
  { content: "VERDICT:PASS\nVERDICT:  PASS\nVERDICT: pass\nVERDICT: FAIL_2", verdict: null },
  { content: "No decision yet.", verdict: null },
] as const;

type Row = {
  commentUuid: string;
  verdict: string;
  startedByType: string;
  startedByUuid: string;
  relation: string;
  authors: Array<{ type: string; uuid: string }>;
  requested: boolean;
  reviewRequestUuid: string | null;
  reviewedVersion: string | null;
};

describe("review verdict migration", () => {
  let database: PGlite;
  let rows: Map<string, Row>;

  async function insertComment(
    uuid: string,
    content: string,
    { targetType = "proposal", targetUuid = "proposal", authorType = "agent", authorUuid = "agent-reviewer", timestamp = CREATED } = {},
  ) {
    await database.query(
      `INSERT INTO "Comment" (uuid, "companyUuid", "targetType", "targetUuid", content, "authorType", "authorUuid", "createdAt", "updatedAt")
       VALUES ($1, 'company', $2, $3, $4, $5, $6, $7, $7)`,
      [uuid, targetType, targetUuid, content, authorType, authorUuid, timestamp],
    );
  }

  beforeAll(async () => {
    database = new PGlite();
    for (const name of (await readdir(MIGRATIONS)).filter((name) => /^\d/.test(name) && name < MIGRATION).sort()) {
      await database.exec(await readFile(join(MIGRATIONS, name, "migration.sql"), "utf8"));
    }
    await database.exec(`
      INSERT INTO "Proposal" (uuid, "companyUuid", "projectUuid", title, "inputType", "inputUuids", status, "createdByType", "createdByUuid", "updatedAt")
      VALUES ('proposal', 'company', 'project', 'Proposal', 'idea', '["idea"]', 'approved', 'user', 'person', '${CREATED}'),
             ('follow-up', 'company', 'project', 'Follow-up', 'document', '["source-doc"]', 'approved', 'agent', 'agent-draft', '${CREATED}'),
             ('draft', 'company', 'project', 'Draft', 'idea', '["idea"]', 'draft', 'agent', 'agent-draft', '${CREATED}');

      INSERT INTO "Document" (uuid, "companyUuid", "projectUuid", "proposalUuid", title, type, "createdByUuid", "updatedAt")
      VALUES ('source-doc', 'company', 'project', 'proposal', 'Source', 'guide', 'person', '${CREATED}');

      INSERT INTO "AgentInstance" (uuid, "companyUuid", "agentUuid", "updatedAt")
      VALUES ('instance', 'company', 'agent-current', '${CREATED}'),
             ('outside-instance', 'other-company', 'outside-agent', '${CREATED}');

      INSERT INTO "Task" (uuid, "companyUuid", "projectUuid", title, status, "isDesign",
        "assigneeType", "assigneeUuid", "ideaUuid", "proposalUuid", "createdByUuid", "createdAt", "updatedAt")
      VALUES
        ('task', 'company', 'project', 'Task', 'to_verify', FALSE,
          'agent_instance', 'instance', NULL, 'proposal', 'person', '${CREATED}', '${CREATED}'),
        ('quick-task', 'company', 'project', 'Quick', 'open', FALSE,
          'user', 'quick-author', 'idea', NULL, 'person', '${CREATED}', '${CREATED}'),
        ('design-task', 'company', 'project', 'Design', 'done', TRUE,
          'agent', 'design-agent', NULL, 'proposal', 'person', '${CREATED}', '${CREATED}'),
        ('closed-task', 'company', 'project', 'Closed', 'closed', FALSE,
          'agent', 'closed-agent', 'idea', NULL, 'person', '${CREATED}', '${CREATED}'),
        ('follow-up-task', 'company', 'project', 'Follow-up', 'done', FALSE,
          'agent', 'fix-agent', NULL, 'follow-up', 'person', '${CREATED}', '${CREATED}'),
        ('draft-task', 'company', 'project', 'Draft', 'done', FALSE,
          'agent', 'draft-agent', NULL, 'draft', 'person', '${CREATED}', '${CREATED}'),
        ('empty-task', 'company', 'project', 'Empty', 'open', FALSE,
          'agent_instance', 'outside-instance', NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('reclaimed-task', 'company', 'project', 'Reclaimed', 'in_progress', FALSE,
          'agent', 'agent-current', NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('pinned-handoff', 'company', 'project', 'Pinned handoff', 'open', FALSE,
          NULL, NULL, NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('retired-handoff', 'company', 'project', 'Retired handoff', 'open', FALSE,
          NULL, NULL, NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('retired-assignment', 'company', 'project', 'Retired assignment', 'open', FALSE,
          NULL, NULL, NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('legacy-pinned-assignment', 'company', 'project', 'Legacy pinned assignment', 'done', FALSE,
          'agent_instance', 'dashboard-pin', NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('unlogged-reassignment', 'company', 'project', 'Unlogged reassignment', 'assigned', FALSE,
          'agent', 'agent-current', NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('later-claimed-task', 'company', 'project', 'Later claim', 'open', FALSE,
          NULL, NULL, NULL, NULL, 'person', '${CREATED}', '${CREATED}'),
        ('released-task', 'company', 'project', 'Released', 'open', FALSE,
          NULL, NULL, NULL, NULL, 'person', '${CREATED}', '${CREATED}');
      UPDATE "Task" SET "assignedAt" = '2026-12-24 10:01:00' WHERE uuid = 'legacy-pinned-assignment';
    `);
    for (const [index, { content }] of cases.entries()) {
      await insertComment(`sample-${index}`, content);
    }
    await insertComment("person-review", "VERDICT: PASS", { authorType: "user", authorUuid: "person" });
    await insertComment("requested-one", "VERDICT: PASS", { targetType: "task", targetUuid: "task", timestamp: "2026-12-24 10:04:35" });
    await insertComment("requested-two", "VERDICT: PASS WITH NOTES", { targetType: "task", targetUuid: "task", timestamp: "2026-12-24 10:05:00" });
    await insertComment("unrequested", "VERDICT: FAIL", { targetType: "task", targetUuid: "task", timestamp: "2026-12-24 10:06:00" });
    await insertComment("later-owner", "VERDICT: PASS", {
      targetType: "task", targetUuid: "task", authorUuid: "agent-current", timestamp: "2026-12-24 10:00:30",
    });
    await insertComment("old-owner", "VERDICT: PASS", { targetType: "task", targetUuid: "task", authorUuid: "agent-old", timestamp: "2026-12-24 10:06:00" });
    await insertComment("idea-review", "VERDICT: FAIL", { targetType: "idea", targetUuid: "idea", authorUuid: "agent-current", timestamp: "2026-12-24 10:07:00" });
    await insertComment("quick-request-answer", "VERDICT: PASS", {
      targetType: "task", targetUuid: "quick-task", timestamp: "2026-12-24 10:00:45",
    });
    await insertComment("unknown", "VERDICT: PASS", { targetType: "task", targetUuid: "empty-task" });
    await insertComment("before-next-claim", "VERDICT: PASS", {
      targetType: "task", targetUuid: "reclaimed-task", authorUuid: "later-claimant", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("during-pinned-ownership", "VERDICT: PASS", {
      targetType: "task", targetUuid: "pinned-handoff", authorUuid: "agent-current", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("during-pinned-ownership-third-party", "VERDICT: PASS", {
      targetType: "task", targetUuid: "pinned-handoff", authorUuid: "agent-reviewer", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("during-retired-handoff", "VERDICT: PASS", {
      targetType: "task", targetUuid: "retired-handoff", authorUuid: "agent-current", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("during-retired-assignment", "VERDICT: PASS", {
      targetType: "task", targetUuid: "retired-assignment", authorUuid: "agent-current", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("dashboard-pin-review", "VERDICT: PASS", {
      targetType: "task", targetUuid: "legacy-pinned-assignment", authorUuid: "agent-current", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("between-conflicting-owners", "VERDICT: PASS", {
      targetType: "task", targetUuid: "unlogged-reassignment", authorUuid: "later-claimant", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("before-first-claim", "VERDICT: PASS", {
      targetType: "task", targetUuid: "later-claimed-task", authorUuid: "later-claimant", timestamp: "2026-12-24 10:02:00",
    });
    await insertComment("released-owner", "VERDICT: PASS", { targetType: "task", targetUuid: "released-task", authorUuid: "agent-old" });
    await insertComment("document", "VERDICT: PASS", { targetType: "document" });
    await insertComment("work-report", "Quoting this verdict in a report\nVERDICT: FAIL", { targetType: "task", targetUuid: "task" });
    await insertComment("identical-work-report", "Quoting this verdict in a report\nVERDICT: FAIL", {
      targetType: "task", targetUuid: "task", timestamp: "2026-12-24 10:00:30",
    });
    await insertComment("ambiguous-direct-verdict", "Quoting this verdict in a report\nVERDICT: FAIL", {
      targetType: "task", targetUuid: "task", timestamp: "2026-12-24 10:00:40",
    });
    await insertComment("verdict-after-report", "Quoting this verdict in a report\nVERDICT: FAIL", {
      targetType: "task", targetUuid: "task", timestamp: "2026-12-24 10:01:03",
    });
    await insertComment("relayed", "VERDICT: FAIL");
    await insertComment("generated", "Assigned to another agent\nVERDICT: FAIL", { targetType: "task", targetUuid: "task" });
    await insertComment("release-comment", "Coordinator released this task. It is open again.\n\n**Reason:** previous note\nVERDICT: FAIL", {
      targetType: "task", targetUuid: "released-task", authorType: "user", authorUuid: "coordinator", timestamp: "2026-12-24 10:01:00",
    });
    const tickText = ': tick at 2026-12-24 17:00 (UTC) skipped, because this run is still active.';
    await insertComment("schedule-skip", `Schedule "Build\nVERDICT: FAIL"${tickText}`, {
      targetType: "task", targetUuid: "task",
    });
    await insertComment("quoted-schedule", `VERDICT: PASS\nThe log said Build${tickText}`, {
      targetType: "task", targetUuid: "task", authorType: "user", authorUuid: "person",
    });
    const requestPreamble = [
      "Team review request — task, round 1",
      "Target: task task (Example task)",
      "Reviewer protocol: load your host's installed task-reviewer instructions",
    ];
    const requestEnvelope = [
      ...requestPreamble,
      `Reviewer: @[Reviewer](agent:${requestReviewer})`,
      `Expected recipient on PASS / PASS WITH NOTES: Coordinator (agent ${requestCoordinator}), the orchestrator`,
      `Expected recipient on FAIL: Producer (agent ${requestProducer}), the task developer`,
    ].join("\n");
    const failedRequest = `${requestEnvelope}\n\nVERDICT: FAIL`;
    await insertComment("request-envelope", failedRequest, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const quotedRequest = requestEnvelope.replace(`Reviewer: @[Reviewer](agent:${requestReviewer})`,
      `Reviewer: @[Coordinator](agent:${requestCoordinator})`);
    await insertComment("request-envelope-with-quoted-request", `${requestEnvelope}\n\nPrior request:\n${quotedRequest}\n\nVERDICT: FAIL`, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const requestWithRecipientPunctuation = failedRequest
      .replace("Coordinator (agent", "Coordinator (agent retired), primary (agent")
      .replace("Producer (agent", "Producer (agent retired), primary (agent");
    await insertComment("request-envelope-with-recipient-punctuation", requestWithRecipientPunctuation, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const requestWithMultilineRecipient = failedRequest.replace("Producer (agent", "Producer (agent retired), primary\nNight shift (agent");
    await insertComment("request-envelope-with-multiline-recipient", requestWithMultilineRecipient, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const requestWithBlankLineRecipient = failedRequest.replace("Producer (agent", "Producer (agent retired), primary\n\nNight shift (agent");
    await insertComment("request-envelope-with-blank-line-recipient", requestWithBlankLineRecipient, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const requestWithProtocolInTitle = failedRequest.replace("Example task)", "Example task\nReviewer protocol: Example title)");
    await insertComment("request-envelope-with-protocol-in-title", requestWithProtocolInTitle, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const requestWithFullProtocolInTitle = failedRequest.replace(
      "Example task)", "Document wake format (example)\nReviewer protocol: load your host's installed task-reviewer instructions\nKeep wording)",
    );
    await insertComment("request-envelope-with-full-protocol-in-title", requestWithFullProtocolInTitle, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    await insertComment("request-shaped-verdict", [...requestPreamble, "VERDICT: PASS"].join("\n"), {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    await insertComment("agent-quoted-envelope", `${requestEnvelope}\nVERDICT: PASS`, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const [requestHeading, requestTarget, ...requestInstructions] = requestEnvelope.split("\n");
    const agentVerdict = [requestHeading, requestTarget, "", "VERDICT: PASS", "The instructions were:", ...requestInstructions].join("\n");
    await insertComment("agent-quoted-instructions", agentVerdict, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    await insertComment("agent-edited-envelope", failedRequest.replace("the task developer", "the orchestrator"), {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    await insertComment("reviewer-quoted-envelope", failedRequest, {
      targetType: "task", targetUuid: "task", authorUuid: requestReviewer,
    });
    await insertComment("agent-redacted-envelope", failedRequest.replace(requestReviewer, "REVIEWER_UUID"), {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const redactedRequest = requestEnvelope.replace(requestReviewer, "REVIEWER_UUID");
    await insertComment("agent-redacted-envelope-with-quote", `${redactedRequest}\n\n${failedRequest}`, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    await insertComment("agent-verdict-before-quote", `${requestEnvelope}\nVERDICT: PASS\n\n${requestEnvelope}`, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const incompleteRequest = requestEnvelope.replace(`@[Reviewer](agent:${requestReviewer})`, "[REDACTED]");
    await insertComment("agent-incomplete-envelope-with-quote", `${incompleteRequest}\n\n${failedRequest}`, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const withoutProtocol = requestEnvelope.replace("Reviewer protocol: load your host's installed task-reviewer instructions\n", "");
    await insertComment("agent-missing-protocol-with-quote", `${withoutProtocol}\n\n${failedRequest}`, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const repeatedProtocol = `${requestPreamble.join("\n")}\n\nVERDICT: FAIL\nCopied instructions:\n${requestInstructions.join("\n")}`;
    await insertComment("agent-verdict-before-instructions", repeatedProtocol, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    const lastRoutingLine = requestEnvelope.split("\n").at(-1);
    await insertComment("agent-verdict-before-routing-quote", `${requestEnvelope}\nVERDICT: PASS\nI used this failure routing:\n${lastRoutingLine}`, {
      targetType: "task", targetUuid: "task", authorUuid: requestCoordinator,
    });
    await insertComment("person-quoted-envelope", failedRequest, {
      targetType: "task", targetUuid: "task", authorType: "user", authorUuid: "person",
    });
    await database.exec(`
      INSERT INTO "Activity" (uuid, "companyUuid", "targetType", "targetUuid", "actorType", "actorUuid", action, value, "createdAt")
      VALUES
        ('handoff', 'company', 'task', 'task', 'agent', 'agent-old', 'handed_off',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"agent-old","commentUuid":"generated"}', '2026-12-24 10:01:00'),
        ('first-claim', 'company', 'task', 'reclaimed-task', 'agent', 'agent-old', 'assigned',
          '{"assigneeType":"agent","assigneeUuid":"agent-old"}', '2026-12-24 10:01:00'),
        ('next-claim', 'company', 'task', 'reclaimed-task', 'agent', 'later-claimant', 'assigned',
          '{"assigneeType":"agent","assigneeUuid":"later-claimant"}', '2026-12-24 10:03:00'),
        ('historic-pin-handoff', 'company', 'task', 'pinned-handoff', 'user', 'coordinator', 'handed_off',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"agent-old","assigneeType":"agent_instance","assigneeUuid":"instance","agentUuid":"agent-current"}', '2026-12-24 10:01:00'),
        ('historic-pin-release', 'company', 'task', 'pinned-handoff', 'user', 'coordinator', 'released',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"agent-current"}', '2026-12-24 10:04:00'),
        ('retired-pin-handoff', 'company', 'task', 'retired-handoff', 'user', 'coordinator', 'handed_off',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"agent-old","assigneeType":"agent_instance","assigneeUuid":"retired-pin","agentUuid":"agent-current"}', '2026-12-24 10:01:00'),
        ('retired-pin-release', 'company', 'task', 'retired-handoff', 'user', 'coordinator', 'released',
          '{"previousAssigneeType":"agent_instance","previousAssigneeUuid":"retired-pin"}', '2026-12-24 10:04:00'),
        ('retired-pin-assignment', 'company', 'task', 'retired-assignment', 'user', 'coordinator', 'assigned',
          '{"assigneeType":"agent_instance","assigneeUuid":"removed-instance"}', '2026-12-24 10:01:00'),
        ('retired-assignment-release', 'company', 'task', 'retired-assignment', 'user', 'coordinator', 'released',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"agent-current"}', '2026-12-24 10:04:00'),
        ('deleted-instance', 'company', 'agent_instance', 'removed-instance', 'user', 'coordinator', 'deleted',
          '{"agentUuid":"agent-current"}', '2026-12-24 10:05:00'),
        ('dashboard-pin-assignment', 'company', 'task', 'legacy-pinned-assignment', 'user', 'coordinator', 'assigned',
          '{"assigneeType":"agent","assigneeUuid":"agent-current","instanceUuid":"dashboard-pin"}', '2026-12-24 10:01:00'),
        ('unlogged-first-owner', 'company', 'task', 'unlogged-reassignment', 'agent', 'agent-old', 'assigned',
          '{"assigneeType":"agent","assigneeUuid":"agent-old"}', '2026-12-24 10:01:00'),
        ('unlogged-owner-handoff', 'company', 'task', 'unlogged-reassignment', 'user', 'coordinator', 'handed_off',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"later-claimant","assigneeType":"agent","assigneeUuid":"agent-current"}', '2026-12-24 10:04:00'),
        ('claim-after-verdict', 'company', 'task', 'later-claimed-task', 'agent', 'later-claimant', 'assigned',
          '{"assigneeType":"agent","assigneeUuid":"later-claimant"}', '2026-12-24 10:03:00'),
        ('release-after-verdict', 'company', 'task', 'later-claimed-task', 'agent', 'later-claimant', 'released',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"later-claimant"}', '2026-12-24 10:04:00'),
        ('after-claim-handoff', 'company', 'task', 'reclaimed-task', 'user', 'coordinator', 'handed_off',
          '{"previousAssigneeType":"agent","previousAssigneeUuid":"later-claimant","assigneeType":"agent","assigneeUuid":"agent-current"}', '2026-12-24 10:04:00'),
        ('release', 'company', 'task', 'released-task', 'user', 'coordinator', 'released',
          '{"from":"in_progress","previousAssigneeType":"agent","previousAssigneeUuid":"agent-old"}', '2026-12-24 10:01:00'),
        ('work-report-activity', 'company', 'task', 'task', 'agent', 'agent-reviewer', 'comment_added',
          jsonb_build_object('report', 'Quoting this verdict in a report' || chr(10) || 'VERDICT: FAIL'), '2026-12-24 10:01:00'),
        ('identical-report-activity', 'company', 'task', 'task', 'agent', 'agent-reviewer', 'comment_added',
          jsonb_build_object('report', 'Quoting this verdict in a report' || chr(10) || 'VERDICT: FAIL'), '2026-12-24 10:01:02'),
        ('submit-one', 'company', 'task', 'task', 'agent', 'agent-current', 'execution_started',
          '{"from":"in_progress","to":"to_verify"}', '2026-12-24 10:01:00'),
        ('request-one', 'company', 'task', 'task', 'agent', 'agent-coordinator', 'review_requested',
          '{"reviewerUuid":"agent-reviewer","turnUuid":"turn-one"}', '2026-12-24 10:02:00'),
        ('request-not-delivered', 'company', 'task', 'task', 'agent', 'agent-coordinator', 'review_requested',
          '{"reviewerUuid":"agent-reviewer","delivered":false}', '2026-12-24 10:02:01'),
        ('reopen', 'company', 'task', 'task', 'agent', 'agent-current', 'execution_started',
          '{"from":"to_verify","to":"in_progress"}', '2026-12-24 10:02:30'),
        ('submit-two', 'company', 'task', 'task', 'agent', 'agent-current', 'execution_started',
          '{"from":"in_progress","to":"to_verify"}', '2026-12-24 10:04:30'),
        ('request-two', 'company', 'task', 'task', 'agent', 'agent-coordinator', 'review_requested',
          '{"reviewerUuid":"agent-reviewer","turnUuid":"turn-two"}', '2026-12-24 10:04:40'),
        ('unchanged', 'company', 'task', 'task', 'agent', 'agent-current', 'execution_started',
          '{"from":"to_verify","to":"to_verify"}', '2026-12-24 10:04:50'),
        ('submit-later', 'company', 'task', 'task', 'agent', 'agent-current', 'execution_started',
          '{"from":"in_progress","to":"to_verify"}', '2026-12-24 11:00:00'),
        ('quick-request', 'company', 'task', 'quick-task', 'agent', 'agent-coordinator', 'review_requested',
          '{"reviewerUuid":"agent-reviewer","turnUuid":"quick-turn"}', '2026-12-24 10:01:00'),
        ('outside-request', 'other-company', 'task', 'task', 'agent', 'outside-agent', 'review_requested',
          '{"reviewerUuid":"agent-reviewer","turnUuid":"outside-turn"}', '2026-12-24 10:01:00');
      INSERT INTO "DaemonSessionTurn" (uuid, "sessionUuid", seq, trigger, "createdAt")
      VALUES ('quick-turn', 'review-session', 1, 'mentioned', '2026-12-24 10:00:40');
      INSERT INTO "ExternalInboundEvent" ("provider", "channel", "ts", "message", "originalAt", "commentUuids")
      VALUES ('slack', 'channel', '1', '{}', '${CREATED}', ARRAY['relayed']);
    `);
    await database.exec(await readFile(join(MIGRATIONS, MIGRATION, "migration.sql"), "utf8"));
    const result = await database.query<Row>('SELECT * FROM "ReviewVerdict"');
    rows = new Map(result.rows.map((row) => [row.commentUuid, row]));
  }, 60_000);

  afterAll(async () => { await database?.close(); });

  it("matches the runtime parser on the same comments", () => {
    for (const [index, { content, verdict }] of cases.entries()) {
      expect(parseVerdict(content), content).toBe(verdict);
      expect(rows.get(`sample-${index}`)?.verdict ?? null, content).toBe(verdict);
    }
  });

  it("stores the historical authors and poster even for a pinned or former owner", () => {
    expect(rows.get("person-review")).toMatchObject({
      startedByType: "user", startedByUuid: "person", relation: "self", authors: [{ type: "user", uuid: "person" }],
      reviewedVersion: null,
    });
    expect(rows.get("later-owner")).toMatchObject({
      startedByUuid: "agent-current", relation: "independent", authors: [{ type: "agent", uuid: "agent-old" }],
    });
    expect(rows.get("old-owner")).toMatchObject({
      startedByUuid: "agent-old", relation: "self",
      authors: [{ type: "agent", uuid: "agent-current" }, { type: "agent", uuid: "agent-old" }],
    });
    expect(rows.get("idea-review")).toMatchObject({
      relation: "self", reviewedVersion: null,
      authors: [{ type: "agent", uuid: "agent-current" }, { type: "agent", uuid: "agent-old" }, { type: "agent", uuid: "draft-agent" }, { type: "agent", uuid: "fix-agent" }, { type: "user", uuid: "quick-author" }],
    });
    expect(rows.get("unknown")).toMatchObject({ relation: "unknown", authors: [] });
    expect(rows.get("before-next-claim")).toMatchObject({
      startedByUuid: "later-claimant", relation: "independent", authors: [{ type: "agent", uuid: "agent-old" }],
    });
    const pinnedAuthors = [{ type: "agent", uuid: "agent-current" }, { type: "agent", uuid: "agent-old" }];
    expect(rows.get("during-pinned-ownership")).toMatchObject({ relation: "self", authors: pinnedAuthors });
    expect(rows.get("during-pinned-ownership-third-party")).toMatchObject({ relation: "independent", authors: pinnedAuthors });
    expect(rows.get("during-retired-handoff")).toMatchObject({ relation: "self", authors: pinnedAuthors });
    expect(rows.get("during-retired-assignment")).toMatchObject({
      relation: "self", authors: [{ type: "agent", uuid: "agent-current" }],
    });
    expect(rows.get("dashboard-pin-review")).toMatchObject({
      relation: "self", authors: [{ type: "agent", uuid: "agent-current" }],
    });
    expect(rows.get("between-conflicting-owners")).toMatchObject({ relation: "unknown", authors: [] });
    expect(rows.get("before-first-claim")).toMatchObject({ relation: "unknown", authors: [] });
    expect(rows.get("released-owner")).toMatchObject({
      relation: "self", authors: [{ type: "agent", uuid: "agent-old" }],
    });
  });

  it("pairs only delivered requests once and uses the task version at each historical verdict", () => {
    expect(rows.get("requested-one")).toMatchObject({
      relation: "independent", requested: true, reviewRequestUuid: "request-one", reviewedVersion: "submit-one",
    });
    expect(rows.get("requested-two")).toMatchObject({
      requested: true, reviewRequestUuid: "request-two", reviewedVersion: "submit-two",
    });
    expect(rows.get("quick-request-answer")).toMatchObject({
      requested: true, reviewRequestUuid: "quick-request", reviewedVersion: null,
    });
    expect(rows.get("unrequested")).toMatchObject({
      requested: false, reviewRequestUuid: null, reviewedVersion: "submit-two",
    });
  });

  it("skips work reports, relays, request and hand-off comments, and other targets", () => {
    for (const excluded of ["work-report", "identical-work-report", "ambiguous-direct-verdict", "relayed", "generated", "release-comment", "request-envelope", "request-envelope-with-quoted-request", "request-envelope-with-recipient-punctuation", "request-envelope-with-multiline-recipient", "request-envelope-with-blank-line-recipient", "request-envelope-with-protocol-in-title", "request-envelope-with-full-protocol-in-title", "schedule-skip", "document"]) {
      expect(rows.has(excluded), excluded).toBe(false);
    }
    expect(rows.get("verdict-after-report")).toMatchObject({ verdict: "fail" });
    expect(rows.get("quoted-schedule")).toMatchObject({ verdict: "pass", startedByUuid: "person" });
    expect(rows.get("request-shaped-verdict")).toMatchObject({ verdict: "pass", startedByUuid: requestCoordinator });
    expect(rows.get("agent-quoted-envelope")).toMatchObject({ verdict: "pass", startedByUuid: requestCoordinator });
    expect(rows.get("agent-quoted-instructions")).toMatchObject({ verdict: "pass", startedByUuid: requestCoordinator });
    expect(rows.get("agent-edited-envelope")).toMatchObject({ verdict: "fail", startedByUuid: requestCoordinator });
    expect(rows.get("reviewer-quoted-envelope")).toMatchObject({ verdict: "fail", startedByUuid: requestReviewer });
    expect(rows.get("agent-redacted-envelope")).toMatchObject({ verdict: "fail", startedByUuid: requestCoordinator });
    expect(rows.get("agent-redacted-envelope-with-quote")).toMatchObject({ verdict: "fail", startedByUuid: requestCoordinator });
    expect(rows.get("agent-verdict-before-quote")).toMatchObject({ verdict: "pass", startedByUuid: requestCoordinator });
    expect(rows.get("agent-incomplete-envelope-with-quote")).toMatchObject({ verdict: "fail", startedByUuid: requestCoordinator });
    expect(rows.get("agent-missing-protocol-with-quote")).toMatchObject({ verdict: "fail", startedByUuid: requestCoordinator });
    expect(rows.get("agent-verdict-before-instructions")).toMatchObject({ verdict: "fail", startedByUuid: requestCoordinator });
    expect(rows.get("agent-verdict-before-routing-quote")).toMatchObject({ verdict: "pass", startedByUuid: requestCoordinator });
    expect(rows.get("person-quoted-envelope")).toMatchObject({ verdict: "fail", startedByUuid: "person" });
  });
});
