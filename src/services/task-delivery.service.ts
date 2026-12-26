// Where a task's work goes: onto the branch of its idea, or into a pull request of its own.
// This is the only place that decides it. Tools, wakes and comments read the answer here and never work out a branch themselves.
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { parseSessionAnchor } from "@/lib/session-anchor";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { featureBranchNameFields, featureBranchNameOf } from "@/services/idea-branches/feature-branch-name";
import { isFinished, shownStatus } from "@/services/idea-branches/shown-status";
import { getIdeaFeatureBranch } from "@/services/idea-feature-branch.service";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";

// Type aliases, not interfaces: the value is stored as JSON in the wake context, which needs an index signature.
export type RepositoryDelivery = {
  /** As recorded, for example "owner/name". */
  repository: string;
  /** Where work in this repository goes. `own_pr` once the idea's pull request there is merged. */
  target: "idea_branch" | "own_pr";
  /** The pull request to use, or the merged one. null: the next delivery opens one. */
  pullRequestUrl: string | null;
  /** The status of that pull request as every screen shows it; null when it has none or it is not known. */
  status: string | null;
};

export type IdeaBranchDelivery = {
  mode: "idea_branch";
  /** The idea's branch, the same in every repository. */
  branch: string;
  /** The task's temporary branch for unfinished work; null for an idea. */
  taskBranch: string | null;
  /** Every repository of the idea. One that is not listed yet has `target: "idea_branch"` and no pull request. */
  repositories: RepositoryDelivery[];
};

export type Delivery = { mode: "own_pr" } | IdeaBranchDelivery;

type DeliveryDb = Pick<typeof prisma, "task" | "proposal" | "idea" | "ideaRepository" | "gitHostConnection">;

const OWN_PR: Delivery = { mode: "own_pr" };

/** Its own prefix: git cannot hold both `idea/x` and `idea/x/task`. */
export const taskBranchName = (taskUuid: string): string => `chorus-task/${taskUuid}`;

/** The idea's branch when its work goes there. `projectUuid`: the idea counts only in this project. */
async function branchOfIdea(db: DeliveryDb, companyUuid: string, ideaUuid: string, projectUuid?: string): Promise<string | null> {
  const idea = await db.idea.findFirst({
    where: { uuid: ideaUuid, companyUuid, ...(projectUuid !== undefined && { projectUuid }) },
    select: { uuid: true, title: true, ...featureBranchNameFields },
  });
  if (!idea) return null;
  return featureBranchNameOf(idea, await getIdeaFeatureBranch(companyUuid, ideaUuid, db))?.name ?? null;
}

type IdeaBranchOfTask = { ideaUuid: string; branch: string; taskBranch: string };

/**
 * The idea's branch and the task's temporary branch, when the task's work goes to the idea's branch. null: it gets a pull request of its own.
 * The idea is the task's direct idea by the rule of `resolveDirectIdeaUuid`: its own link, else the first input idea of its proposal.
 * An idea in another project than the task does not count: the reader of the task may not see that project, and a record there is refused.
 */
export async function ideaBranchOfTask(companyUuid: string, taskUuid: string, db: DeliveryDb = prisma): Promise<IdeaBranchOfTask | null> {
  const task = await db.task.findFirst({
    where: { uuid: taskUuid, companyUuid }, select: { projectUuid: true, ideaUuid: true, proposalUuid: true },
  });
  if (!task) return null;
  let ideaUuid = task.ideaUuid;
  if (!ideaUuid && task.proposalUuid) {
    const proposal = await db.proposal.findFirst({
      where: { uuid: task.proposalUuid, companyUuid }, select: { inputType: true, inputUuids: true },
    });
    ideaUuid = proposal && directIdeaUuidOfProposal(proposal);
  }
  if (!ideaUuid) return null;
  const branch = await branchOfIdea(db, companyUuid, ideaUuid, task.projectUuid);
  return branch === null ? null : { ideaUuid, branch, taskBranch: taskBranchName(taskUuid) };
}

/**
 * Where work goes in each repository of the idea, oldest repository first. Only pull requests on the idea's branch count:
 *
 * | pull requests on the idea's branch      | target      | pullRequestUrl |
 * | none, with or without a branch record   | idea_branch | null           |
 * | one that is not merged or closed        | idea_branch | that one       |
 * | one merged, and none still open         | own_pr      | the merged one |
 * | only closed ones                        | idea_branch | null           |
 *
 * A pull request whose status is not known yet counts as open. The newest one wins among several of a kind.
 */
async function repositoriesOf(db: DeliveryDb, companyUuid: string, ideaUuid: string, branch: string): Promise<RepositoryDelivery[]> {
  const [repositories, connected] = await Promise.all([
    db.ideaRepository.findMany({
      where: { companyUuid, ideaUuid },
      orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
      include: { branches: { where: { branch, prNumber: { not: null } }, orderBy: [{ createdAt: "desc" }, { uuid: "desc" }] } },
    }),
    connectedGitHosts(companyUuid, db),
  ]);
  return repositories.map((repository) => {
    const pullRequests = repository.branches.map((row) => ({
      url: row.prUrl, status: shownStatus(row, { connected: connected.has(repository.hostId) }).status,
    }));
    const open = pullRequests.find((pullRequest) => !isFinished(pullRequest));
    const merged = pullRequests.find(({ status }) => status === "merged");
    const used = open ?? merged;
    return {
      repository: repository.repo,
      target: !open && merged ? "own_pr" : "idea_branch",
      pullRequestUrl: used?.url ?? null,
      status: used?.status ?? null,
    };
  });
}

/** Where the work of a task goes. A task that does not exist gets `own_pr`: the caller has checked access to the task. */
export async function getTaskDelivery(companyUuid: string, taskUuid: string, db: DeliveryDb = prisma): Promise<Delivery> {
  const found = await ideaBranchOfTask(companyUuid, taskUuid, db);
  if (!found) return OWN_PR;
  const { ideaUuid, branch, taskBranch } = found;
  return { mode: "idea_branch", branch, taskBranch, repositories: await repositoriesOf(db, companyUuid, ideaUuid, branch) };
}

/** Where the work of an idea's tasks goes, for a wake that starts the whole idea. It names no temporary branch. */
export async function getIdeaDelivery(companyUuid: string, ideaUuid: string, db: DeliveryDb = prisma): Promise<Delivery> {
  const branch = await branchOfIdea(db, companyUuid, ideaUuid);
  if (branch === null) return OWN_PR;
  return { mode: "idea_branch", branch, taskBranch: null, repositories: await repositoriesOf(db, companyUuid, ideaUuid, branch) };
}

// ===== Wakes =====

/** The wakes on an idea that start its tasks. Every other wake on an idea is about planning, not about delivering. */
const IDEA_DELIVERY_ACTIONS = new Set(["start_development", "yolo_requested"]);
/** No work is left to deliver for these. */
const FINISHED_TASK_STATUSES = new Set(["done", "closed"]);

export interface WakeRef {
  /** The caller's own key for this wake; the result is keyed by it. */
  key: string;
  action: string;
  entityType: string;
  entityUuid: string;
  /** The session the wake starts in, where it is known. A review session is told nothing: a reviewer never pushes. */
  sessionId?: string | null;
}

type Assignee = { uuid: string; assigneeType: string | null; assigneeUuid: string | null };

/** The UUIDs of these tasks or ideas that are assigned to this agent, or to one of its instances. */
async function assignedTo(companyUuid: string, agentUuid: string, rows: Assignee[]): Promise<Set<string>> {
  const owned = new Set<string>();
  for (const row of rows) {
    if (await resolveAssigneeAgentUuid(companyUuid, row.assigneeType, row.assigneeUuid) === agentUuid) owned.add(row.uuid);
  }
  return owned;
}

/**
 * What each wake tells its recipient about delivery, by the wake's key. A wake is in the result only when its work goes to the idea's branch
 * and the recipient has the task, or the idea for Start Development and Yolo: only that agent may push. A review request, a finished task
 * and every other wake are left out, so they stay as they were before delivery existed.
 *
 * Never throws. When the answer can't be worked out, the wake goes without it and the agent reads `delivery` from the task.
 */
export async function wakeDeliveries(companyUuid: string, agentUuid: string, wakes: WakeRef[]): Promise<Map<string, IdeaBranchDelivery>> {
  const result = new Map<string, IdeaBranchDelivery>();
  const asked = wakes.filter((wake) => !(wake.sessionId && parseSessionAnchor(wake.sessionId).kind === "review"));
  const uuidsOf = (wanted: WakeRef[]) => [...new Set(wanted.map((wake) => wake.entityUuid))];
  const taskUuids = uuidsOf(asked.filter((wake) => wake.entityType === "task"));
  const ideaUuids = uuidsOf(asked.filter((wake) => wake.entityType === "idea" && IDEA_DELIVERY_ACTIONS.has(wake.action)));
  if (!taskUuids.length && !ideaUuids.length) return result;

  const deliveries = new Map<string, IdeaBranchDelivery>();
  const add = async (entityType: "task" | "idea", entityUuid: string) => {
    try {
      const delivery = entityType === "task" ? await getTaskDelivery(companyUuid, entityUuid) : await getIdeaDelivery(companyUuid, entityUuid);
      if (delivery.mode === "idea_branch") deliveries.set(`${entityType}:${entityUuid}`, delivery);
    } catch (err) {
      logger.warn({ err, companyUuid, agentUuid, entityType, entityUuid }, "Could not work out where the work goes; the wake is sent without delivery");
    }
  };
  try {
    const select = { uuid: true, assigneeType: true, assigneeUuid: true } as const;
    const [tasks, ideas] = await Promise.all([
      taskUuids.length
        ? prisma.task.findMany({ where: { companyUuid, uuid: { in: taskUuids } }, select: { ...select, status: true } })
        : [],
      ideaUuids.length ? prisma.idea.findMany({ where: { companyUuid, uuid: { in: ideaUuids } }, select }) : [],
    ]);
    const unfinished = tasks.filter((task) => !FINISHED_TASK_STATUSES.has(task.status));
    for (const uuid of await assignedTo(companyUuid, agentUuid, unfinished)) await add("task", uuid);
    for (const uuid of await assignedTo(companyUuid, agentUuid, ideas)) await add("idea", uuid);
  } catch (err) {
    logger.warn({ err, companyUuid, agentUuid }, "Could not read who has the work; the wake is sent without delivery");
  }

  for (const wake of asked) {
    if (wake.entityType === "idea" && !IDEA_DELIVERY_ACTIONS.has(wake.action)) continue;
    const delivery = deliveries.get(`${wake.entityType}:${wake.entityUuid}`);
    if (delivery) result.set(wake.key, delivery);
  }
  return result;
}

/** `wakeDeliveries` for one wake. */
export async function wakeDelivery(companyUuid: string, agentUuid: string, wake: Omit<WakeRef, "key">): Promise<IdeaBranchDelivery | null> {
  return (await wakeDeliveries(companyUuid, agentUuid, [{ ...wake, key: "wake" }])).get("wake") ?? null;
}

/**
 * `wakeDeliveries` for stored notifications of one agent, by notification UUID. A notification does not say which session its wake started in,
 * so a review request is found through the turn it queued. Only a mention can be one.
 */
export async function notificationDeliveries(
  companyUuid: string,
  agentUuid: string,
  notifications: Array<{ uuid: string; action: string; entityType: string; entityUuid: string }>,
  isWake: (action: string) => boolean,
): Promise<Map<string, IdeaBranchDelivery>> {
  try {
    const wakes = notifications.filter(({ action, entityType }) =>
      isWake(action) && (entityType === "task" || (entityType === "idea" && IDEA_DELIVERY_ACTIONS.has(action))));
    if (!wakes.length) return new Map();
    const mentions = wakes.filter(({ action }) => action === "mentioned").map(({ uuid }) => uuid);
    const turns = mentions.length ? await prisma.daemonSessionTurn.findMany({
      where: { wakeNotificationUuid: { in: mentions }, session: { companyUuid } },
      select: { wakeNotificationUuid: true, session: { select: { sessionId: true } } },
    }) : [];
    const sessionOf = new Map(turns.map((turn) => [turn.wakeNotificationUuid, turn.session.sessionId]));
    return await wakeDeliveries(companyUuid, agentUuid, wakes.map((wake) => ({ ...wake, key: wake.uuid, sessionId: sessionOf.get(wake.uuid) })));
  } catch (err) {
    logger.warn({ err, companyUuid, agentUuid }, "Could not work out delivery for these notifications; they are listed without it");
    return new Map();
  }
}
