import { as, log, rest, save, state, step } from "./lib.mjs";
const DOC = "# PRD: slug helper\n\nTitles become lower-case slugs with single dashes.\n\n- `slug(\"Hello,  big World\")` returns `hello-big-world`\n- no dash at the start or end\n- a title without letters or digits gives an empty string\n\nCode: `src/slug.mjs` and `test/slug.test.mjs` in the repository `/tmp/riker-c3a2d267/demo`. Run `node --test` there.";
/** Creates an idea and a submitted proposal by Author. Managed: the owner (a person) assigns Coordinator, who delegates to Author. */
export async function newProposal(project, label, managed) {
  const projectUuid = state.projects[project];
  const idea = await rest("POST", `/api/projects/${projectUuid}/ideas`, { title: `${label}: slug helper`, content: "Turn titles into slugs for links." });
  const lead = managed ? "Coordinator" : "Author";
  if (managed) await rest("POST", `/api/ideas/${idea.uuid}/claim`, { agentUuid: state.agents.Coordinator });
  else await as("Author", "chorus_claim_idea", { ideaUuid: idea.uuid });
  await as(lead, "chorus_pm_skip_elaboration", { ideaUuid: idea.uuid, reason: "Test data, the scope is clear" });
  if (managed) await as("Coordinator", "chorus_delegate_team_product", { ideaUuid: idea.uuid, agentUuid: state.agents.Author });
  const p = await as("Author", "chorus_pm_create_proposal", { projectUuid, title: `${label}: slug helper plan`, description: "Add a slug helper with tests.", inputType: "idea", inputUuids: [idea.uuid] });
  await as("Author", "chorus_pm_add_document_draft", { proposalUuid: p.uuid, type: "prd", title: "PRD: slug helper", content: DOC });
  await as("Author", "chorus_pm_add_task_draft", { proposalUuid: p.uuid, title: `${label}: build the slug helper`, description: "Build `slug` in `src/slug.mjs` with tests, as the PRD says. Repository: /tmp/riker-c3a2d267/demo.", storyPoints: 1, priority: "medium", kind: "implementation", acceptanceCriteriaItems: [{ description: "slug follows the three rules of the PRD, and `node --test` passes", required: true }] });
  const s = await as("Author", "chorus_pm_submit_proposal", { proposalUuid: p.uuid });
  const item = { idea: idea.uuid, proposal: p.uuid, project, managed: Boolean(managed) };
  (state.items ??= {})[label] = item; save(); log(`${label} proposal submitted`, { ...item, status: s.status });
  return item;
}
/** After approval: Author does the task and submits it. */
export async function submitTask(label) {
  const item = state.items[label];
  if (!item.task) {
    const { tasks } = await as("Author", "chorus_list_tasks", { projectUuid: state.projects[item.project], proposalUuids: [item.proposal] });
    item.task = tasks[0].uuid; save();
    if (item.managed) await as("Coordinator", "chorus_pm_assign_task", { taskUuid: item.task, agentUuid: state.agents.Author });
    else await as("Author", "chorus_claim_task", { taskUuid: item.task });
  }
  if ((await as("Author", "chorus_get_task", { taskUuid: item.task })).status !== "in_progress") await as("Author", "chorus_update_task", { taskUuid: item.task, status: "in_progress" });
  const t = await as("Author", "chorus_get_task", { taskUuid: item.task });
  await as("Author", "chorus_report_criteria_self_check", { taskUuid: item.task, criteria: t.acceptanceCriteriaItems.map(({ uuid }) => ({ uuid, devStatus: "passed", devEvidence: "node --test: 4 passed" })) });
  await as("Author", "chorus_submit_for_verify", { taskUuid: item.task, summary: "slug helper with 3 tests, commit on main of the demo repository" });
  log(`${label} task submitted`, item.task); return item.task;
}
export const ask = (who, label, targetType, round = 1) => step(`${label} ${targetType}: ${who} asks for round ${round}`, as(who, "chorus_request_review", { targetType, targetUuid: state.items[label][targetType], round }));
export const verdict = (who, label, targetType, v = "PASS", extra = {}) => step(`${label} ${targetType}: ${who} posts ${v}`, as(who, "chorus_add_comment", { targetType, targetUuid: state.items[label][targetType], content: `Read the plan and the code, ran \`node --test\`: 4 passed.\n\nVERDICT: ${v}`, ...extra }));
export async function badges(who, label, targetType) {
  const { comments } = await as(who, "chorus_get_comments", { targetType, targetUuid: state.items[label][targetType] });
  const r = comments.filter((c) => c.review).map((c) => ({ by: c.author.name, ...c.review })); log(`${label} ${targetType}: badge data`, r); return r;
}
export async function markPassed(who, label) {
  const t = await as(who, "chorus_get_task", { taskUuid: state.items[label].task });
  await as(who, "chorus_mark_acceptance_criteria", { taskUuid: t.uuid, criteria: t.acceptanceCriteriaItems.map(({ uuid }) => ({ uuid, status: "passed", evidence: "3 tests passed" })) });
}
export const approve = (who, label) => step(`${label} proposal: ${who} approves`, as(who, "chorus_admin_approve_proposal", { proposalUuid: state.items[label].proposal }));
export const verify = async (who, label) => { await markPassed(who, label); return step(`${label} task: ${who} verifies`, as(who, "chorus_admin_verify_task", { taskUuid: state.items[label].task })); };
