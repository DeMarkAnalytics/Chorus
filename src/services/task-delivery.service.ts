// Where a task's work goes: onto the branch of its idea, or into a pull request of its own.
// This is the only place that decides it. Tools, wakes and comments read the answer here and never work out a branch themselves.
import type { Notification } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { escapeMentions } from "@/lib/mention-format";
import { prisma } from "@/lib/prisma";
import { parseSessionAnchor } from "@/lib/session-anchor";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { featureBranchNameFields, featureBranchNameOf } from "@/services/idea-branches/feature-branch-name";
import { isFinished, shownStatus } from "@/services/idea-branches/shown-status";
import { directIdeasOfTasks } from "@/services/idea-branches/direct-idea";
import { featureBranchPolicyFields, resolveIdeaFeatureBranches } from "@/services/idea-feature-branch.service";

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

type DeliveryDb = Pick<typeof prisma, "task" | "proposal" | "idea" | "ideaRepository" | "gitHostConnection" | "$queryRaw">;

const OWN_PR: Delivery = { mode: "own_pr" };

/** Its own prefix: git cannot hold both `idea/x` and `idea/x/task`. */
export const taskBranchName = (taskUuid: string): string => `chorus-task/${taskUuid}`;

async function branchesOfIdeas(db: DeliveryDb, companyUuid: string, ideaUuids: string[]) {
  if (!ideaUuids.length) return new Map<string, { projectUuid: string; branch: string }>();
  const ideas = await db.idea.findMany({
    where: { uuid: { in: ideaUuids }, companyUuid },
    select: { ...featureBranchPolicyFields, projectUuid: true, ...featureBranchNameFields },
  });
  const policies = await resolveIdeaFeatureBranches(companyUuid, ideas, db);
  return new Map(ideas.flatMap((idea) => {
    const name = featureBranchNameOf(idea, policies.get(idea.uuid) ?? null);
    return name ? [[idea.uuid, { projectUuid: idea.projectUuid, branch: name.name }] as const] : [];
  }));
}

type IdeaBranchOfTask = { ideaUuid: string; branch: string; taskBranch: string };

/**
 * The idea's branch and the task's temporary branch, when the task's work goes to the idea's branch. null: it gets a pull request of its own.
 * The idea is the task's direct idea, found as the branch records find it: its own link, else the first input idea of its proposal.
 * An idea in another project than the task does not count: the reader of the task may not see that project, and a record there is refused.
 */
export async function ideaBranchOfTask(companyUuid: string, taskUuid: string, db: DeliveryDb = prisma): Promise<IdeaBranchOfTask | null> {
  const task = await db.task.findFirst({
    where: { uuid: taskUuid, companyUuid }, select: { uuid: true, projectUuid: true, ideaUuid: true, proposalUuid: true },
  });
  if (!task) return null;
  const ideaUuid = (await directIdeasOfTasks(db, companyUuid, [task])).get(task.uuid);
  if (!ideaUuid) return null;
  const found = (await branchesOfIdeas(db, companyUuid, [ideaUuid])).get(ideaUuid);
  return found?.projectUuid === task.projectUuid ? { ideaUuid, branch: found.branch, taskBranch: taskBranchName(taskUuid) } : null;
}

/** Oldest repository first. Prefer the newest live PR on the idea branch, then the newest merged PR. */
async function repositoriesOfIdeas(db: DeliveryDb, companyUuid: string, branches: Map<string, string>): Promise<Map<string, RepositoryDelivery[]>> {
  const result = new Map<string, RepositoryDelivery[]>();
  if (!branches.size) return result;
  const [repositories, connected] = await Promise.all([
    db.ideaRepository.findMany({
      where: { companyUuid, ideaUuid: { in: [...branches.keys()] } },
      orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
      include: { branches: { where: { branch: { in: [...new Set(branches.values())] }, prNumber: { not: null } }, orderBy: [{ createdAt: "desc" }, { uuid: "desc" }] } },
    }),
    connectedGitHosts(companyUuid, db),
  ]);
  for (const repository of repositories) {
    const branch = branches.get(repository.ideaUuid);
    const pullRequests = repository.branches.filter(row => row.branch === branch).map((row) => ({
      url: row.prUrl, status: shownStatus(row, { connected: connected.has(repository.hostId) }).status,
    }));
    const open = pullRequests.find((pullRequest) => !isFinished(pullRequest));
    const merged = pullRequests.find(({ status }) => status === "merged");
    const used = open ?? merged;
    const list = result.get(repository.ideaUuid) ?? [];
    list.push({
      repository: repository.repo,
      target: !open && merged ? "own_pr" : "idea_branch",
      pullRequestUrl: used?.url ?? null,
      status: used?.status ?? null,
    });
    result.set(repository.ideaUuid, list);
  }
  return result;
}

/** Where the work of a task goes. A task that does not exist gets `own_pr`: the caller has checked access to the task. */
export async function getTaskDelivery(companyUuid: string, taskUuid: string, db: DeliveryDb = prisma): Promise<Delivery> {
  const found = await ideaBranchOfTask(companyUuid, taskUuid, db);
  if (!found) return OWN_PR;
  const { ideaUuid, branch, taskBranch } = found;
  return { mode: "idea_branch", branch, taskBranch, repositories: (await repositoriesOfIdeas(db, companyUuid, new Map([[ideaUuid, branch]]))).get(ideaUuid) ?? [] };
}

/** Where the work of an idea's tasks goes, for a wake that starts the whole idea. It names no temporary branch. */
export async function getIdeaDelivery(companyUuid: string, ideaUuid: string, db: DeliveryDb = prisma): Promise<Delivery> {
  const found = (await branchesOfIdeas(db, companyUuid, [ideaUuid])).get(ideaUuid);
  if (!found) return OWN_PR;
  const { branch } = found;
  return { mode: "idea_branch", branch, taskBranch: null, repositories: (await repositoriesOfIdeas(db, companyUuid, new Map([[ideaUuid, branch]]))).get(ideaUuid) ?? [] };
}

// ===== Wakes =====

/** The wakes on an idea that start its tasks. Every other wake on an idea is about planning, not about delivering. */
const IDEA_DELIVERY_ACTIONS = new Set(["start_development", "yolo_requested"]);
/** No work is left to deliver for these. */
const FINISHED_TASK_STATUSES = ["done", "closed"];

export interface WakeRef {
  /** The caller's own key for this wake; the result is keyed by it. */
  key: string;
  action: string;
  entityType: string;
  entityUuid: string;
  /** The authorized project of a stored notification, which may predate an entity move. */
  projectUuid: string | null;
  /** The session the wake starts in, where it is known. A review session is told nothing: a reviewer never pushes. */
  sessionId?: string | null;
}

type Assignee = { assigneeType: string | null; assigneeUuid: string | null };

async function assignmentFilter(companyUuid: string, agentUuid: string, rows: Assignee[]) {
  const instanceUuids = [...new Set(rows.flatMap(row => row.assigneeType === "agent_instance" && row.assigneeUuid ? [row.assigneeUuid] : []))];
  const instances = instanceUuids.length ? await prisma.agentInstance.findMany({
    where: { companyUuid, agentUuid, uuid: { in: instanceUuids } }, select: { uuid: true },
  }) : [];
  const owned = new Set(instances.map(({ uuid }) => uuid));
  return ({ assigneeType, assigneeUuid }: Assignee) =>
    assigneeType === "agent" ? assigneeUuid === agentUuid : assigneeType === "agent_instance" && assigneeUuid !== null && owned.has(assigneeUuid);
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

  const deliveries = new Map<string, { projectUuid: string; delivery: IdeaBranchDelivery }>();
  try {
    const select = { uuid: true, assigneeType: true, assigneeUuid: true } as const;
    const [tasks, ideas] = await Promise.all([
      taskUuids.length ? prisma.task.findMany({
        where: { companyUuid, uuid: { in: taskUuids }, status: { notIn: FINISHED_TASK_STATUSES } },
        select: { ...select, ideaUuid: true, proposalUuid: true, projectUuid: true },
      }) : [],
      ideaUuids.length ? prisma.idea.findMany({ where: { companyUuid, uuid: { in: ideaUuids } }, select }) : [],
    ]);
    const isAssigned = await assignmentFilter(companyUuid, agentUuid, [...tasks, ...ideas]);
    const assignedTasks = tasks.filter(isAssigned);
    const assignedIdeas = ideas.filter(isAssigned);
    const directIdeas = await directIdeasOfTasks(prisma, companyUuid, assignedTasks);
    const candidateUuids = [...new Set([...assignedIdeas.map(({ uuid }) => uuid), ...[...directIdeas.values()].filter(uuid => uuid !== null)])];
    const branches = await branchesOfIdeas(prisma, companyUuid, candidateUuids);
    const destinations = new Map<string, { ideaUuid: string; projectUuid: string; branch: string; taskBranch: string | null }>();
    for (const { uuid } of assignedIdeas) {
      const found = branches.get(uuid);
      if (found) destinations.set(`idea:${uuid}`, { ideaUuid: uuid, ...found, taskBranch: null });
    }
    for (const task of assignedTasks) {
      const ideaUuid = directIdeas.get(task.uuid);
      if (!ideaUuid) continue;
      const found = branches.get(ideaUuid);
      if (found?.projectUuid === task.projectUuid) {
        destinations.set(`task:${task.uuid}`, { ideaUuid, ...found, taskBranch: taskBranchName(task.uuid) });
      }
    }
    const repositories = await repositoriesOfIdeas(prisma, companyUuid,
      new Map([...destinations.values()].map(({ ideaUuid, branch }) => [ideaUuid, branch])),
    );
    for (const [key, { ideaUuid, projectUuid, branch, taskBranch }] of destinations) {
      deliveries.set(key, {
        projectUuid,
        delivery: { mode: "idea_branch", branch, taskBranch, repositories: repositories.get(ideaUuid) ?? [] },
      });
    }
  } catch (err) {
    logger.warn({ err, companyUuid, agentUuid }, "Could not work out where the work goes; the wake is sent without delivery");
  }

  for (const wake of asked) {
    if (wake.entityType === "idea" && !IDEA_DELIVERY_ACTIONS.has(wake.action)) continue;
    const found = deliveries.get(`${wake.entityType}:${wake.entityUuid}`);
    if (found?.projectUuid === wake.projectUuid) {
      result.set(wake.key, found.delivery);
    }
  }
  return result;
}

/** `wakeDeliveries` for one wake. */
export async function wakeDelivery(companyUuid: string, agentUuid: string, wake: Omit<WakeRef, "key">): Promise<IdeaBranchDelivery | null> {
  return (await wakeDeliveries(companyUuid, agentUuid, [{ ...wake, key: "wake" }])).get("wake") ?? null;
}

type StoredWake = Pick<Notification,
  "uuid" | "action" | "entityType" | "entityUuid" | "projectUuid" | "isReviewRequest" | "actorType" | "actorName" | "entityTitle" | "message">;

/** Older writers have no review marker. Their canonical review snippet can be truncated mid-envelope. */
function isLegacyReviewMention(notification: StoredWake): boolean {
  if (notification.isReviewRequest !== null || notification.action !== "mentioned" ||
      notification.actorType !== "agent" || notification.entityType !== "task") return false;
  const prefix = `${notification.actorName} mentioned you: "`;
  if (!notification.message.startsWith(prefix) || !notification.message.endsWith('"')) return false;
  const snippet = notification.message.slice(prefix.length, -1);
  const header = /^Team review request — task, round [0-9]+\n/.exec(snippet);
  if (!header) return false;
  const target = `Target: task ${notification.entityUuid} (`;
  const detail = snippet.slice(header[0].length);
  if (!detail.startsWith(target)) return false;
  const requestLabel = "Review request ID: ";
  if (detail.includes(`)\n${requestLabel}`)) return true;
  // Mention snippets longer than 120 characters end in an ellipsis.
  if (snippet.length !== 120 || !snippet.endsWith("...")) return false;
  const envelope = `${target}${escapeMentions(notification.entityTitle)})\n${requestLabel}`;
  return envelope.startsWith(detail.slice(0, -3));
}

/**
 * Delivery for stored notifications, keyed by UUID. Older review mentions can also be recognized by their queued turn.
 */
export async function notificationDeliveries(
  companyUuid: string,
  agentUuid: string,
  notifications: StoredWake[],
  isWake: (action: string) => boolean,
): Promise<Map<string, IdeaBranchDelivery>> {
  try {
    const wakes = notifications.filter(notification => {
      const { action, entityType, isReviewRequest } = notification;
      return !isReviewRequest && isWake(action) &&
        (entityType === "task" || (entityType === "idea" && IDEA_DELIVERY_ACTIONS.has(action))) &&
        !isLegacyReviewMention(notification);
    });
    if (!wakes.length) return new Map();
    const mentions = wakes.filter(({ action, isReviewRequest }) => action === "mentioned" && isReviewRequest === null).map(({ uuid }) => uuid);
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
