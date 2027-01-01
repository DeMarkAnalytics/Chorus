// Inventory guards for project-level access control (task: REST, pages &
// server actions enforcement). These are deliberately source-level: they fail
// when a NEW route or server action is added without an access check, which
// behavioural tests cannot catch.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative, sep } from "path";

const ROOT = join(__dirname, "..", "..", "..", "..");
const API_DIR = join(ROOT, "src", "app", "api");
const DASHBOARD_DIR = join(ROOT, "src", "app", "(dashboard)");
const ACTIONS_DIR = join(ROOT, "src", "actions");

function walk(dir: string, pick: (file: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      out.push(...walk(full, pick));
    } else if (pick(full)) {
      out.push(full);
    }
  }
  return out;
}

const rel = (file: string) => relative(ROOT, file).split(sep).join("/");

// Any of these in a route file counts as an access check.
const ROUTE_ACCESS = /\b(requireProjectAccess|requireEntityAccess|requireProjectOperation|getProjectAccess)\b|project-member\.service|project-group(-preview)?\.service/;

// Schedule and at-job handlers check the level each route names, then delegate project authorization to their services.
const SCHEDULE_ROUTE = /^src\/app\/api\/(?:schedules|at-jobs)\//;
const SCHEDULE_ACCESS = /withScheduleAccess\b/;
const SCHEDULE_SERVICE = /@\/services\/(?:schedule|at-job)(?:-runner)?\.service/;

// Design link and snapshot routes delegate project authorization to the design services.
const DESIGN_ROUTE = /^src\/app\/api\/design\/(?:links|snapshots)\//;
const DESIGN_SERVICE = /@\/services\/design-plugins\/(?:link|snapshot|session|assets|embed)\.service/;
const DESIGN_SERVICE_FILES = ["link", "snapshot", "session", "assets", "embed"].map((n) => `src/services/design-plugins/${n}.service.ts`);

// A set of tasks belongs to a proposal, which its service looks up and checks.
const TASK_SET_ROUTE = /^src\/app\/api\/task-sets\//;
const TASK_SET_SERVICE = /@\/services\/task-set\.service/;

const GROUP_ROUTE = /^src\/app\/api\/project-groups(?:\/|\/\[uuid\]\/)/;
const GROUP_ACCESS = /\b(requireGroupOperation|getGroupAccess)\b|project-group(-member|-preview)?\.service/;

// Routes that address a single project or one of its entities MUST check access.
const PROJECT_OR_ENTITY_ROUTE = [
  /^src\/app\/api\/projects\/\[uuid\]\//,
  /^src\/app\/api\/(tasks|ideas|proposals|documents|references)\/\[uuid\]\//,
  /^src\/app\/api\/(comments|references)\/route\.ts$/,
  /^src\/app\/api\/entities\//,
  /^src\/app\/api\/mentionables\/route\.ts$/,
  /^src\/app\/api\/mentionables\/resolve\/route\.ts$/,
];

// Every other route must be listed here with the reason it needs no per-project
// check. Adding a route to the API without classifying it fails the test.
const NON_PROJECT_ROUTES: Record<string, string> = {
  "src/app/api/admin/companies/[uuid]/route.ts": "SuperAdmin panel (unchanged by design)",
  "src/app/api/admin/companies/route.ts": "SuperAdmin panel",
  "src/app/api/admin/companies/local/route.ts": "SuperAdmin-only atomic workspace and initial local admin bootstrap",
  "src/app/api/admin/companies/[uuid]/initial-admin/route.ts": "SuperAdmin-only preactivation bootstrap recovery; tenant lock, persisted activation guard and expected principal revalidated in service",
  "src/app/api/auth/local/accept/route.ts": "single-use tenant-bound credential acceptance with throttling",
  "src/app/api/auth/local/login/route.ts": "tenant-bound local authentication with throttling",
  "src/app/api/workspace/users/route.ts": "local human Workspace Admin gate and tenant/state revalidation in service",
  "src/app/api/workspace/users/[uuid]/route.ts": "local human Workspace Admin gate, tenant-bound lifecycle transaction",
  "src/app/api/workspace/users/[uuid]/credentials/route.ts": "local human Workspace Admin gate, tenant-bound credential issuance",
  "src/app/api/admin/login/route.ts": "SuperAdmin auth",
  "src/app/api/admin/session/route.ts": "SuperAdmin auth",
  "src/app/api/agent-connections/route.ts": "agent/daemon connection registry (owner-scoped)",
  "src/app/api/agent-report/plan-limits/route.ts": "agent API key only; writes the calling agent's own plan-limit samples, identity never read from the body",
  "src/app/api/agent-teams/route.ts": "human-only personal templates; company and owner scoped in agent-team service, no project authority granted",
  "src/app/api/agent-teams/[uuid]/route.ts": "human-only personal template CRUD; company and creator revalidated in service",
  "src/app/api/agent-teams/candidates/route.ts": "human-only own-agent candidates scoped by company and owner in service",
  "src/app/api/external-comms/config/[provider]/route.ts": "deployment-wide provider settings; workspace admin of the bound workspace only, no project data",
  "src/app/api/external-comms/config/[provider]/users/route.ts": "active workspace users for a provider mapping; workspace admin of the bound workspace only, no project data",
  "src/app/api/git-hosts/[hostId]/connection/route.ts": "company-wide Git host token; workspace admin only, no project data",
  "src/app/api/design/config/[providerId]/route.ts": "company-wide plugin config; workspace admin only, no project data",
  "src/app/api/design/credentials/[providerId]/route.ts": "caller's own design token (company and actor scoped); listing all needs a workspace admin; revoking another's needs one or the agent's owner",
  "src/app/api/design/providers/route.ts": "provider list with the caller's own token status; company scoped, no project data",
  "src/app/api/agents/[uuid]/route.ts": "agent management (owner or workspace admin)",
  "src/app/api/agents/[uuid]/capabilities/route.ts": "agent inventory (own agents; all for workspace admins and the allow-list), no project data",
  "src/app/api/agents/[uuid]/queue/route.ts": "agent work queue (own agents; all for workspace admins and the allow-list); titles filtered by accessibleProjectUuids in agent-queue.service",
  "src/app/api/agents/[uuid]/sessions/route.ts": "agent sessions (owner or workspace admin)",
  "src/app/api/agents/dashboard/route.ts": "agent list with presence, busy time and limits (own agents; all for workspace admins and the allow-list), no project data",
  "src/app/api/agents/route.ts": "company agent list; create for the caller",
  "src/app/api/session-limits/activity/route.ts": "company-level session limit audit entries (no project); workspace admin or allow-listed user only",
  "src/app/api/api-keys/[uuid]/route.ts": "API key revocation (agent owner or workspace admin)",
  "src/app/api/api-keys/route.ts": "API keys (list: agent owner or workspace admin; create: agent owner)",
  "src/app/api/auth/callback/route.ts": "auth",
  "src/app/api/auth/check-default/route.ts": "auth",
  "src/app/api/auth/company-oidc/route.ts": "auth",
  "src/app/api/auth/default-login/route.ts": "auth",
  "src/app/api/auth/identify/route.ts": "auth",
  "src/app/api/auth/logout/route.ts": "auth",
  "src/app/api/auth/me/route.ts": "auth",
  "src/app/api/users/me/avatar/route.ts": "authenticated human self only, tenant-scoped avatar update with same-origin enforcement",
  "src/app/api/users/me/name/route.ts": "authenticated human self only, tenant-scoped display-name update with same-origin enforcement",
  "src/app/api/users/me/preferences/route.ts": "authenticated human self only, tenant-scoped UI preference read and update with same-origin enforcement on writes",
  "src/app/api/auth/sync-token/route.ts": "auth",
  "src/app/api/daemon-directory-requests/[uuid]/route.ts": "daemon directory discovery (owner-scoped)",
  "src/app/api/daemon-directory-requests/route.ts": "daemon directory discovery",
  "src/app/api/daemon-sessions/[sessionUuid]/instruction/route.ts": "daemon session (owner-scoped; wake paths filtered by realtime/notification task)",
  "src/app/api/daemon-sessions/[sessionUuid]/repoint/route.ts": "daemon session (owner-scoped)",
  "src/app/api/daemon-sessions/[sessionUuid]/route.ts": "daemon session (owner-scoped)",
  "src/app/api/daemon-sessions/ad-hoc/route.ts": "daemon session (owner-scoped)",
  "src/app/api/daemon-sessions/cli/route.ts": "daemon CLI session (agent self-scoped)",
  "src/app/api/daemon-sessions/cli/[sessionUuid]/heartbeat/route.ts": "daemon CLI session (agent self-scoped)",
  "src/app/api/daemon-sessions/cli/[sessionUuid]/release/route.ts": "daemon CLI session (agent self-scoped)",
  "src/app/api/daemon-sessions/route.ts": "daemon session (owner-scoped)",
  "src/app/api/daemon/connection-heartbeat/route.ts": "daemon transport",
  "src/app/api/daemon/control/route.ts": "daemon transport",
  "src/app/api/daemon/directory-request/report/route.ts": "daemon transport",
  "src/app/api/daemon/execution-state/route.ts": "daemon transport",
  "src/app/api/daemon/executions/route.ts": "daemon transport",
  "src/app/api/daemon/pending-turns/route.ts": "daemon transport",
  // add-swarm-run-single-agent: project access is enforced in swarm-run.service
  // (requireEntityAccess on the target / requireProjectAccess on the run's project).
  "src/app/api/swarm-runs/route.ts": "swarm run create / list; target and Idea access checked in swarm-run.service",
  "src/app/api/swarm-runs/eligibility/route.ts": "swarm eligibility; target viewer + editor access checked in swarm-run.service",
  "src/app/api/swarm-runs/executors/route.ts": "swarm executor list; target viewer access + main agent / its owner checked in swarm-executor.service",
  "src/app/api/swarm-runs/[uuid]/route.ts": "swarm run read / plan edit; run project access checked in swarm-run.service",
  "src/app/api/swarm-runs/[uuid]/events/route.ts": "swarm event log; run project viewer access checked in swarm-run.service",
  "src/app/api/swarm-runs/[uuid]/confirm/route.ts": "swarm confirm; user editor access on project and target checked in swarm-run.service",
  "src/app/api/swarm-runs/[uuid]/cancel/route.ts": "swarm cancel; main agent / project editor checked in swarm-run.service",
  "src/app/api/swarm-runs/[uuid]/revoked-merge/route.ts": "revoked-branch merge confirmation; run project viewer / editor access + main agent owner checked in swarm-revoked-merge.service",
  "src/app/api/daemon/swarm-attempts/[uuid]/received/route.ts": "daemon transport; attempt owned by the caller's agent + connection (swarm-dispatch.service)",
  "src/app/api/daemon/swarm-attempts/[uuid]/ack/route.ts": "daemon transport; attempt owned by the caller's agent + connection (swarm-dispatch.service)",
  "src/app/api/daemon/swarm-attempts/[uuid]/exit/route.ts": "daemon transport; attempt owned by the caller's agent + connection (swarm-dispatch.service)",
  "src/app/api/daemon/swarm-attempts/[uuid]/verify/route.ts": "daemon transport; attempt owned by the caller's agent + connection (swarm-dispatch.service)",
  "src/app/api/daemon/swarm-workers/[uuid]/worktree/route.ts": "daemon transport; only the run's main agent (the caller's own key) may report its worker worktrees (swarm-dispatch.service)",
  "src/app/api/daemon/swarm-workers/[uuid]/retained-head/route.ts": "daemon transport; only the worker's executor (the caller's own key) may report its retained branch HEAD (swarm-revoked-merge.service)",
  "src/app/api/swarm-worker/context/route.ts": "chw_ worker credential bound to one attempt (no project authority)",
  "src/app/api/swarm-worker/heartbeat/route.ts": "chw_ worker credential bound to one attempt (no project authority)",
  "src/app/api/swarm-worker/progress/route.ts": "chw_ worker credential bound to one attempt (no project authority)",
  "src/app/api/swarm-worker/deliver/route.ts": "chw_ worker credential bound to one attempt (no project authority)",
  "src/app/api/daemon/report-interrupt/route.ts": "daemon transport",
  "src/app/api/daemon/resume/route.ts": "daemon transport",
  "src/app/api/daemon/transcript/route.ts": "daemon transport",
  "src/app/api/daemon/turn-advance/route.ts": "daemon transport",
  "src/app/api/events/notifications/route.ts": "per-actor notification channel",
  "src/app/api/events/route.ts": "SSE — filtered by accessible project set (realtime/notifications task)",
  "src/app/api/health/route.ts": "health check",
  "src/app/api/ideas/conversational/route.ts": "conversational idea entry — project checked in daemon-instruction.service (realtime/notifications task)",
  "src/app/api/mcp/route.ts": "MCP transport — central gate in tool wrapper (MCP task)",
  "src/app/api/me/assignments/route.ts": "multi-project — service-layer filtering (listings task)",
  "src/app/api/notifications/[uuid]/archive/route.ts": "own notifications",
  "src/app/api/notifications/[uuid]/read/route.ts": "own notifications",
  "src/app/api/notifications/preferences/route.ts": "own notifications",
  "src/app/api/notifications/read-all/route.ts": "own notifications",
  "src/app/api/notifications/route.ts": "own notifications",
  "src/app/api/notifications/unread-count/route.ts": "own notifications",
  "src/app/api/pending/route.ts": "multi-project — accessibleProjectUuids filtering in pending-actions.service",
  "src/app/api/project-visits/pin/route.ts": "multi-project — service-layer filtering (listings task)",
  "src/app/api/project-visits/route.ts": "multi-project — service-layer filtering (listings task)",
  "src/app/api/project-visits/visit/route.ts": "multi-project — service-layer filtering (listings task)",
  "src/app/api/projects/agent-cwd-options/route.ts": "user's own agent cwd options (no project data)",
  "src/app/api/projects/route.ts": "project list (listings task) + create (creator auto-admin, access core)",
  "src/app/api/review-status/route.ts": "getReviewStatusForDialog authorizes the stored target's project in the same snapshot as the status read",
  "src/app/api/search/route.ts": "multi-project — service-layer filtering (listings task)",
  "src/app/api/session/route.ts": "auth session",
  "src/app/api/sessions/[uuid]/route.ts": "agent session (owner or workspace admin)",
};

describe("API route access inventory", () => {
  const routes = walk(API_DIR, (f) => f.endsWith(`${sep}route.ts`)).map((f) => ({ file: f, path: rel(f) }));

  it("finds the API routes", () => {
    expect(routes.length).toBeGreaterThan(50);
  });

  it("every project/entity route calls a project-access helper", () => {
    const missing = routes
      .filter((r) => PROJECT_OR_ENTITY_ROUTE.some((re) => re.test(r.path)))
      .filter((r) => !ROUTE_ACCESS.test(readFileSync(r.file, "utf8")))
      .map((r) => r.path);
    expect(missing).toEqual([]);
  });

  it("every other route is explicitly classified as non-project", () => {
    const unclassified = routes
      .filter((r) => !PROJECT_OR_ENTITY_ROUTE.some((re) => re.test(r.path)))
      .filter((r) => !GROUP_ROUTE.test(r.path))
      .filter((r) => !SCHEDULE_ROUTE.test(r.path))
      .filter((r) => !DESIGN_ROUTE.test(r.path))
      .filter((r) => !TASK_SET_ROUTE.test(r.path))
      .filter((r) => !(r.path in NON_PROJECT_ROUTES))
      .map((r) => r.path);
    expect(unclassified).toEqual([]);
  });

  it("every task set route delegates to the service that checks access", () => {
    const setRoutes = routes.filter((r) => TASK_SET_ROUTE.test(r.path));
    expect(setRoutes).not.toEqual([]);
    expect(setRoutes.filter((r) => !TASK_SET_SERVICE.test(readFileSync(r.file, "utf8"))).map((r) => r.path)).toEqual([]);
    expect(readFileSync(join(ROOT, "src/services/task-set.service.ts"), "utf8")).toMatch(ROUTE_ACCESS);
  });

  it("every group route delegates discovery and explicit authority to a shared group service", () => {
    expect(routes.filter((r) => GROUP_ROUTE.test(r.path))
      .filter((r) => !GROUP_ACCESS.test(readFileSync(r.file, "utf8")))
      .map((r) => r.path)).toEqual([]);
  });

  it("lists every schedule and at-job route that people who may not change schedules can call", () => {
    const open = routes.filter((r) => SCHEDULE_ROUTE.test(r.path)).flatMap((r) => {
      const source = readFileSync(r.file, "utf8");
      const handlers = [...source.matchAll(/^export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gm)];
      return handlers.flatMap(({ 1: method, index }) => {
        const level = /^export const \w+ = withScheduleAccess(?:<[^>]*>)?\(\s*"manage"/.test(source.slice(index));
        return level ? [] : [`${method} ${r.path.replace(/^src\/app\/api\/|\/route\.ts$/g, "")}`];
      });
    });
    expect(open.sort()).toEqual([
      "GET at-jobs", "GET at-jobs/[uuid]",
      "GET schedules", "GET schedules/[uuid]", "GET schedules/[uuid]/runs",
      "GET schedules/options", // only without a project
    ]);
  });

  it("every schedule and at-job route checks its level and calls its service", () => {
    expect(routes.filter((r) => SCHEDULE_ROUTE.test(r.path))
      .filter((r) => {
        const source = readFileSync(r.file, "utf8");
        return !SCHEDULE_ACCESS.test(source) || !SCHEDULE_SERVICE.test(source);
      })
      .map((r) => r.path)).toEqual([]);
  });

  it("every design link/snapshot route calls a design service that checks project access", () => {
    expect(routes.filter((r) => DESIGN_ROUTE.test(r.path))
      .filter((r) => !DESIGN_SERVICE.test(readFileSync(r.file, "utf8")))
      .map((r) => r.path)).toEqual([]);
    expect(DESIGN_SERVICE_FILES.filter((f) => !ROUTE_ACCESS.test(readFileSync(join(ROOT, f), "utf8")))).toEqual([]);
  });

  it("the allowlist has no stale entries", () => {
    const existing = new Set(routes.map((r) => r.path));
    expect(Object.keys(NON_PROJECT_ROUTES).filter((p) => !existing.has(p))).toEqual([]);
  });
});

// ===== Server actions =====

const ACTION_ACCESS = /\b(denyUnlessProjectAccess|denyUnlessEntityAccess|denyUnlessProjectOperation|requireProjectAccess|requireEntityAccess|requireProjectOperation)\b/;

// Exported server actions that intentionally carry no per-project check.
const NON_PROJECT_ACTIONS: Record<string, string> = {
  "src/actions/project.ts#createProject": "creates a new project; creator becomes admin (access core)",
  "src/app/(dashboard)/projects/[uuid]/dashboard/panels/actions.ts#getProjectsAndGroupsAction":
    "company-wide move-target picker; listProjects/listProjectGroups filter by accessibleProjectWhere(auth)",
  "src/app/(dashboard)/workspace-actions.ts#getWorkspaceAgentsAction":
    "scope resolver (requireProjectAccess / getGroupAccess / accessibleProjectWhere) runs in the service",
  "src/app/(dashboard)/workspace-actions.ts#getWorkspaceScopeOptionsAction":
    "dropdown options come from accessibleProjectWhere(auth); no project argument",
  "src/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions.ts#getPmAgentsAction":
    "company-wide assignee candidates (caller's agents + company users); no project argument",
  "src/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/actions.ts#allowSetToStartAction":
    "allowSetToStart looks up the proposal of the set and requires a person with editor access",
  "src/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions.ts#getDeveloperAgentsAction":
    "company-wide assignee candidates (caller's agents + company users); no project argument",
  "src/app/(dashboard)/pending/actions.ts#approveProposalFromPending":
    "viewer check in guardProposal/guardTask, then delegates to the detail-page action which enforces editor access",
  "src/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions.ts#updateTaskStatusAction":
    "delegates to changeTaskStatus or verifyTaskAction, each of which enforces task editor access",
  "src/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions.ts#sendTaskBackFromPendingAction":
    "delegates to changeTaskStatus, which enforces task editor access",
  "src/app/(dashboard)/pending/actions.ts#rejectProposalFromPending":
    "viewer check in guardProposal/guardTask, then delegates to the detail-page action which enforces editor access",
  "src/app/(dashboard)/pending/actions.ts#verifyTaskFromPending":
    "viewer check in guardProposal/guardTask, then delegates to the detail-page action which enforces editor access",
  "src/app/(dashboard)/pending/actions.ts#reopenTaskFromPending":
    "viewer check in guardProposal/guardTask, then delegates to the detail-page action which enforces editor access",
  "src/app/(dashboard)/pending/actions.ts#wakeFromPending":
    "findPendingStop returns only the viewer's own stops in projects they can see; requestStopWake then needs edit access",
  "src/app/(dashboard)/pending/actions.ts#cancelWakeFromPending":
    "findPendingStop returns only the viewer's own stops in projects they can see; cancelStopWake then needs edit access",
  "src/app/(dashboard)/pending/actions.ts#dismissFromPending":
    "findPendingStop returns only the viewer's own stops in projects they can see",
  "src/app/(dashboard)/pending/actions.ts#undoDismissFromPending":
    "findPendingStop returns only the viewer's own stops in projects they can see",
  "src/app/(dashboard)/pending/approval-request-actions.ts#answerApprovalRequestAction":
    "answerRequest checks project access on the stored target, then addressee or workspace admin",
  "src/app/(dashboard)/pending/actions.ts#confirmSwarmPlanFromPending":
    "guardSwarmRun reads through getRun (project viewer check); confirmPlan re-checks editor access on the project and target",
  "src/app/(dashboard)/pending/actions.ts#cancelSwarmPlanFromPending":
    "guardSwarmRun reads through getRun (project viewer check); cancelRun enforces project editor access",
};

// Whole files of server actions that are not project-scoped.
const NON_PROJECT_ACTION_FILES: Record<string, string> = {
  "src/app/(dashboard)/agents/[uuid]/actions.ts": "agent limits for human sessions, on agents the user may see, no project data; an agent's limits by its managers, the company default by workspace admins and the allow-list",
  "src/app/(dashboard)/settings/actions.ts": "user/agent settings (agents, keys and sessions by owner or workspace admin) — no project data",
};

// Split a module into its exported async functions' source text.
function exportedFunctions(source: string): { name: string; body: string }[] {
  const re = /^export async function (\w+)/gm;
  const starts: { name: string; index: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) starts.push({ name: m[1], index: m.index });
  return starts.map((s, i) => ({
    name: s.name,
    body: source.slice(s.index, i + 1 < starts.length ? starts[i + 1].index : source.length),
  }));
}

describe("server action access inventory", () => {
  const files = [
    ...walk(DASHBOARD_DIR, (f) => f.endsWith(".ts") && !f.endsWith(".d.ts")),
    ...walk(ACTIONS_DIR, (f) => f.endsWith(".ts")),
  ].filter((f) => /^\s*["']use server["']/m.test(readFileSync(f, "utf8").slice(0, 200)));

  it("finds the server action modules", () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it("every exported project-scoped server action checks project access", () => {
    const missing: string[] = [];
    for (const file of files) {
      const path = rel(file);
      if (path in NON_PROJECT_ACTION_FILES) continue;
      for (const fn of exportedFunctions(readFileSync(file, "utf8"))) {
        const key = `${path}#${fn.name}`;
        if (key in NON_PROJECT_ACTIONS) continue;
        if (!ACTION_ACCESS.test(fn.body)) missing.push(key);
      }
    }
    expect(missing).toEqual([]);
  });

  it("allowlists have no stale entries", () => {
    const paths = new Set(files.map(rel));
    expect(Object.keys(NON_PROJECT_ACTION_FILES).filter((p) => !paths.has(p))).toEqual([]);
    const keys = new Set(
      files.flatMap((f) => exportedFunctions(readFileSync(f, "utf8")).map((fn) => `${rel(f)}#${fn.name}`)),
    );
    expect(Object.keys(NON_PROJECT_ACTIONS).filter((k) => !keys.has(k))).toEqual([]);
  });
});
