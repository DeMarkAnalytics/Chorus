// Made-up data for the screens of the color task f908351f (Agents, Pending, Settings and the rest).
// Run once, after seed.mjs, seed2.mjs and seed3.mjs. Rows have the shape the services write.
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const S = JSON.parse(readFileSync(DIR + "/seed.json", "utf8"));
const c = await db();
const { company, me, sam, atlas, scout, web } = S;
const ins = async (table, row, key = "uuid") => {
  const data = key ? { [key]: randomUUID(), ...row } : row;
  const cols = Object.keys(data);
  const arrays = new Set(["roles", "capabilities", "candidateAgentUuids", "writeScope"]);
  await c.query(
    `INSERT INTO "${table}" (${cols.map((k) => `"${k}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((k) => (!arrays.has(k) && data[k] !== null && typeof data[k] === "object" && !(data[k] instanceof Date) ? JSON.stringify(data[k]) : data[k])),
  );
  return data[key];
};
const ago = (min) => new Date(Date.now() - min * 60000);
const now = new Date();
const T = Object.values(S.T);
const [tConvert, tLazy, tSizes, tMeasure, tRemove, tBudget] = T;
await c.query("BEGIN");

// ---------------------------------------------------------------- Agents, keys and worker sessions (Settings)
const agent = (name, roles = ["developer_agent"]) => ins("Agent", { companyUuid: company, name, ownerUuid: me, roles });
const vega = await agent("Vega", ["pm_agent"]);
const juno = await agent("Juno");
const key = (agentUuid, name, prefix, usedMin) => ins("ApiKey", {
  companyUuid: company, agentUuid, name, keyPrefix: prefix, keyHash: createHash("sha256").update(randomUUID()).digest("hex"),
  ...(usedMin !== null && { lastUsed: ago(usedMin) }), createdAt: ago(9000),
});
await key(atlas, "Atlas on the studio computer", "cho_Xk3f", 2);
await key(scout, "Scout", "cho_Qm7a", 35);
await key(vega, "Vega", "cho_Pt2c", 4000);
await key(juno, "Juno", "cho_Lw9d", null);
const workerSession = (agentUuid, name, status, min) => ins("AgentSession", {
  companyUuid: company, agentUuid, name, description: `${name} of the website relaunch`, status, lastActiveAt: ago(min), createdAt: ago(min + 300), updatedAt: ago(min),
  ...(status === "active" && { reportedActivity: "working", reportedActivityAt: ago(min) }),
});
const front = await workerSession(atlas, "frontend-worker", "active", 1);
await workerSession(atlas, "docs-worker", "closed", 500);
await workerSession(scout, "picture-worker", "active", 3);
await ins("SessionTaskCheckin", { sessionUuid: front, taskUuid: tConvert, checkinAt: ago(30) }, null);

// ---------------------------------------------------------------- Connections, runs and conversations (Agents page, Pending "Execution")
const instance = (agentUuid, host, cwd) => ins("AgentInstance", { companyUuid: company, agentUuid, host, cwd, updatedAt: now });
const connection = async (agentUuid, clientType, host, cwd, online, seenMin) => ins("DaemonConnection", {
  companyUuid: company, agentUuid, clientType, clientVersion: "0.25.0", host, cwd, startedAt: ago(600), agentInstanceUuid: await instance(agentUuid, host, cwd),
  capabilities: ["interrupt", "resume", "chat"], status: online ? "online" : "offline", connectedAt: ago(600), lastSeenAt: ago(seenMin),
  ...(!online && { disconnectedAt: ago(seenMin) }), updatedAt: now,
});
const cAtlas = await connection(atlas, "claude_code", "studio-mac", "/work/website", true, 0);
const cAtlas2 = await connection(atlas, "claude_code", "build-box", "/srv/website", true, 0);
const cScout = await connection(scout, "codex", "studio-mac", "/work/website", true, 0);
const cVega = await connection(vega, "hermes", "planning-box", "/work/plans", false, 190);
const run = (agentUuid, connectionUuid, entityType, entityUuid, status, min, extra = {}) => ins("DaemonExecution", {
  companyUuid: company, agentUuid, connectionUuid, entityType, entityUuid, status, startedAt: ago(min), createdAt: ago(min), updatedAt: ago(Math.max(min - 5, 0)), ...extra,
});
const session = (agentUuid, sessionId, title, extra = {}) => ins("DaemonSession", {
  companyUuid: company, agentUuid, sessionId, title, lastTurnAt: ago(2), totalInputTokens: 182000, totalOutputTokens: 9400, totalCacheReadTokens: 1240000,
  createdAt: ago(300), updatedAt: now, ...extra,
});
const turn = (sessionUuid, seq, trigger, status, min, extra = {}) => ins("DaemonSessionTurn", {
  sessionUuid, seq, trigger, status, startedAt: ago(min), createdAt: ago(min), ...(status !== "running" && status !== "pending" && { endedAt: ago(Math.max(min - 4, 0)) }), ...extra,
});
// Atlas: one run at work, one waiting, and a conversation about the search idea.
const runAtlas = await run(atlas, cAtlas, "task", tConvert, "running", 12, { sessionId: `task:${tConvert}`, rootIdeaUuid: S.I.images, directIdeaUuid: S.I.images });
await run(atlas, cAtlas, "task", tBudget, "queued", 3, { startedAt: null, rootIdeaUuid: S.I.images, directIdeaUuid: S.I.images });
await run(atlas, cAtlas2, "idea", S.I.search, "ended", 240, { sessionId: S.I.search, rootIdeaUuid: S.I.search, directIdeaUuid: S.I.search });
const sAtlas = await session(atlas, `task:${tConvert}`, "Convert pictures at build time", { directIdeaUuid: S.I.images, originConnectionUuid: cAtlas, runtimeCwd: "/work/website" });
await turn(sAtlas, 1, "task_assigned", "ended", 40, { usage: { inputTokens: 91000, outputTokens: 4200 } });
await turn(sAtlas, 2, "human_instruction", "ended", 25, { promptText: "Keep the JPEG fallback until Priya answers.", usage: { inputTokens: 60000, outputTokens: 3100 } });
await turn(sAtlas, 3, "mentioned", "running", 12, { executionUuid: runAtlas });
const sSearch = await session(atlas, S.I.search, "Search on the site", { directIdeaUuid: S.I.search, originConnectionUuid: cAtlas2, lastTurnAt: ago(230), runtimeCwd: "/srv/website" });
await turn(sSearch, 1, "elaboration", "ended", 240, { usage: { inputTokens: 31000, outputTokens: 2100 } });
// Scout: a run that a crash stopped (Pending: "Stopped run").
const runScout = await run(scout, cScout, "task", tLazy, "interrupted", 50, { sessionId: `task:${tLazy}`, interruptedReason: "crash", rootIdeaUuid: S.I.images, directIdeaUuid: S.I.images });
const sScout = await session(scout, `task:${tLazy}`, "Load pictures below the fold late", { directIdeaUuid: S.I.images, originConnectionUuid: cScout, lastTurnAt: ago(45) });
await turn(sScout, 1, "task_assigned", "interrupted", 50, { executionUuid: runScout, interruptedReason: "crash" });
// Juno: a turn that did not start (Pending: "Failed turn").
const sJuno = await session(juno, `task:${tSizes}`, "Sizes for phone, tablet and desktop", { directIdeaUuid: S.I.images, lastTurnAt: ago(90) });
await turn(sJuno, 1, "task_assigned", "ended", 90, {
  wakeError: { kind: "startup", source: "claude", message: "The agent program did not start: no sign-in on this computer.", details: null, exitCode: 1, signal: null },
});
// Vega: offline with a task in progress (Pending: "Agent offline").
await c.query(`UPDATE "Task" SET status = 'in_progress', "assigneeType" = 'agent', "assigneeUuid" = $1, "assignedAt" = $2 WHERE uuid = $3`, [vega, ago(400), tMeasure]);

// ---------------------------------------------------------------- Pending: a swarm suggestion, a request for approval, questions on a task
const swarm = await ins("SwarmRun", {
  companyUuid: company, projectUuid: web, targetType: "idea", targetUuid: S.I.search, rootIdeaUuid: S.I.search, mainAgentUuid: atlas, mainSessionId: S.I.search,
  createdByType: "agent", createdByUuid: atlas, mode: "readonly", status: "pending_confirmation",
  goal: "Find every page that shows a search field today, and the script that each one loads.", budgetTier: "small", planVersion: 1,
  maxWorkers: 3, workerTimeoutSec: 1800, budgetTokens: 200000, candidateAgentUuids: [atlas, juno], createdAt: ago(20), updatedAt: ago(20),
});
for (const [index, goal] of ["List the pages with a search field", "Find the script each page loads", "Compare the two lists"].entries()) {
  await ins("SwarmWorker", { companyUuid: company, runUuid: swarm, index, goal, input: {}, expectedOutput: "A list", status: "pending", executorAgentUuid: index === 1 ? juno : atlas, kind: "research", updatedAt: now });
}
const request = await ins("ApprovalRequest", {
  companyUuid: company, targetType: "task", targetUuid: tRemove, question: "Remove the old picture script now?",
  details: "No page loads it since Monday. The shop still links to it from two old mails.",
  options: [{ id: "remove", label: "Remove it" }, { id: "wait", label: "Wait a month" }], recommendedOptionId: "wait",
  addressees: [{ type: "user", uuid: me }], status: "open", createdByUuid: scout, createdAt: ago(75), updatedAt: ago(75),
});
const round = await ins("QuestionRound", { companyUuid: company, targetType: "task", targetUuid: tSizes, roundNumber: 1, status: "pending_answers", createdByType: "agent", createdByUuid: juno, updatedAt: now, createdAt: ago(130), addressees: [{ type: "user", uuid: me }] });
await ins("Question", { roundUuid: round, questionId: "q1", text: "Which widths count as a tablet?", category: "scope", options: [{ id: "a", label: "600 to 1024 px" }, { id: "b", label: "768 to 1024 px" }] });

// ---------------------------------------------------------------- The task panel: comments with mentions, and the activity list
const comment = (targetUuid, content, author, min) => ins("Comment", { companyUuid: company, targetType: "task", targetUuid, content, createdAt: ago(min), updatedAt: ago(min), ...author });
await comment(tConvert, `The build step writes AVIF and WebP for every product picture. @[Atlas](agent:${atlas}) the menu icons are SVG, so they stay as they are.`, { authorType: "agent", authorUuid: scout }, 180);
await comment(tConvert, `Blocked: the AVIF encoder needs a license for commercial use. @[Sam Ortiz](user:${sam}) can you check it with legal?`, { authorType: "agent", authorUuid: scout }, 60);
await comment(tConvert, `@[Sam Ortiz](user:${sam}) please look at the size numbers in #214. @[Scout](agent:${scout}) keep the JPEG fallback until Sam answers.\n\n\`\`\`ts\nconst formats = ["avif", "webp", "jpeg"] as const; // newest first\nexport const quality = { avif: 50, webp: 75, jpeg: 80 };\n\`\`\``, { authorType: "user", authorUuid: me }, 35);
await comment(tConvert, "A long note follows, so that the comment is cut and shows its link. ".repeat(12), { authorType: "user", authorUuid: sam }, 20);
const act = (min, action, actor, value = null, targetUuid = tConvert) => ins("Activity", {
  companyUuid: company, projectUuid: web, targetType: "task", targetUuid, action, value, createdAt: ago(min),
  actorType: actor === me || actor === sam ? "user" : "agent", actorUuid: actor,
});
await act(4300, "created", atlas, { title: "Convert pictures at build time", proposalUuid: S.P.images });
await act(1500, "assigned", me);
await act(1450, "handed_off", me, { previousAssigneeType: "agent", previousAssigneeUuid: atlas, previousAssigneeName: "Atlas", assigneeType: "agent", assigneeUuid: scout, assigneeName: "Scout", reason: "Atlas is busy with the menu" });
// A branch record is stored on the idea today. This row is on the task, to show the text of the entry.
await act(1440, "branch_recorded", scout, { repo: "northwind-studio/website", branch: "feat/avif-fallback" });
await act(540, "blocked", scout, { reason: "Waits for the test pictures from the shop team" });
await act(480, "unblocked", sam);
await act(60, "blocked", scout, { reason: "Waits for the license of the AVIF encoder", waitingOn: { type: "user", uuid: sam, name: "Sam Ortiz" } });
await act(30, "approval_requested", scout);
await act(12, "approval_answered", sam);

// ---------------------------------------------------------------- Branches and pull requests of the idea
const repo = await ins("IdeaRepository", { companyUuid: company, ideaUuid: S.I.images, hostId: "github", repo: "northwind-studio/website", repoKey: "northwind-studio/website", url: "https://github.com/northwind-studio/website", addedByType: "agent", addedByUuid: scout, createdAt: ago(5000) });
const branch = async (name, pr, status, by, min, tasks = []) => {
  const uuid = await ins("IdeaBranch", {
    companyUuid: company, repositoryUuid: repo, branch: name, createdAt: ago(min + 100), updatedAt: ago(min),
    ...(pr && { prNumber: pr, prUrl: `https://github.com/northwind-studio/website/pull/${pr}` }),
    ...(status && { reportedStatus: status, reportedByType: by === me || by === sam ? "user" : "agent", reportedByUuid: by, reportedAt: ago(min) }),
    ...(status === "merged" && { mergedAt: ago(min) }),
  });
  for (const taskUuid of tasks) await ins("IdeaBranchTask", { branchUuid: uuid, taskUuid }, null);
};
await branch("spike/resize-in-the-browser", 198, "closed", sam, 7000);
await branch("feat/picture-element", 201, "merged", scout, 5600);
await branch("chore/image-pipeline-config", 209, "approved", me, 300, [tBudget]);
await branch("feat/avif-fallback", 215, "draft", scout, 120, [tConvert]);
await branch("feat/lazy-size-hints", null, null, scout, 100, [tLazy]);
await branch("feat/webp-build-step", 214, "open", scout, 24, [tConvert]);

// ---------------------------------------------------------------- Notifications of the signed-in person
const note = (min, action, entityType, entityUuid, entityTitle, message, actor = { actorType: "agent", actorUuid: atlas, actorName: "Atlas" }, extra = {}) => ins("Notification", {
  companyUuid: company, projectUuid: web, recipientType: "user", recipientUuid: me, entityType, entityUuid, entityTitle, projectName: "Website relaunch",
  action, message, ...actor, createdAt: ago(min), updatedAt: ago(min), ...extra,
});
const samActor = { actorType: "user", actorUuid: sam, actorName: "Sam Ortiz" };
const scoutActor = { actorType: "agent", actorUuid: scout, actorName: "Scout" };
await note(3, "approval_requested", "task", tRemove, "Remove the old picture script", "Scout asks: Remove the old picture script now?", scoutActor, { approvalRequestUuid: request });
await note(6, "swarm_run_completed", "idea", S.I.search, "Search on the site", `Swarm run ${swarm} finished: 3 of 3 parts done. The result is ready.`);
await note(9, "swarm_request_cancelled", "idea", S.I.search, "Search on the site", `Swarm run ${swarm} was cancelled by Sam Ortiz.`, samActor);
await note(12, "swarm_run_auto_finalized", "idea", S.I.search, "Search on the site", `Swarm run ${swarm} ended by itself.`);
await note(15, "mentioned", "task", tConvert, "Convert pictures at build time", "Scout mentioned you in a comment", scoutActor);
await note(20, "comment_added", "task", tConvert, "Convert pictures at build time", "Sam Ortiz commented", samActor);
await note(30, "proposal_approved", "proposal", S.P.images, "Faster pictures", "Sam Ortiz approved the proposal", samActor);
await note(40, "proposal_rejected", "proposal", S.P.chat, "A chat window", "Sam Ortiz rejected the proposal", samActor);
await note(50, "task_verified", "task", tBudget, "Budget check in the build", "Sam Ortiz verified the task", samActor);
await note(60, "task_reopened", "task", tRemove, "Remove the old picture script", "Sam Ortiz reopened the task", samActor);
await note(70, "task_handed_off", "task", tConvert, "Convert pictures at build time", "The task went from Atlas to Scout", samActor);
await note(80, "task_assigned", "task", tSizes, "Sizes for phone, tablet and desktop", "Sam Ortiz assigned the task to Juno", samActor);
await note(90, "pull_request_ready", "idea", S.I.images, "Faster pictures", "A pull request can be merged");
await note(100, "pull_request_too_large", "idea", S.I.images, "Faster pictures", "A pull request is very large");
await note(110, "task_set_can_start", "idea", S.I.images, "Faster pictures", "Set 2 can start");
await note(120, "at_job_missed", "task", tMeasure, "Measure the product pages", "A planned run was missed");
await note(130, "report_created", "idea", S.I.images, "Faster pictures", "Atlas wrote a report");
await note(140, "proposal_submitted", "proposal", S.P.contact, "A way to write to us", "Scout submitted a proposal", scoutActor);

await c.query("COMMIT");
writeFileSync(DIR + "/seedc.json", JSON.stringify({ vega, juno, swarm, request, connections: { cAtlas, cAtlas2, cScout, cVega }, tasks: { tConvert, tLazy, tSizes, tMeasure, tRemove, tBudget } }, null, 2));
console.log("seeded the agents area");
await c.end();
