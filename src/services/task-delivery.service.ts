// Where a task's work goes: onto the branch of its idea, or into a pull request of its own.
// This is the only place that decides it. Tools, wakes and comments read the answer here and never work out a branch themselves.
import type { Notification } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { mentionContextSnippet, MENTION_MARKER_SOURCE } from "@/lib/mention-format";
import { prisma } from "@/lib/prisma";
import { parseSessionAnchor } from "@/lib/session-anchor";
import { connectedGitHosts } from "@/services/git-hosts/connection.service";
import { setBranchName } from "@/services/idea-branches/branch-name";
import { branchOfIdea, branchesOfIdeas } from "@/services/idea-branches/idea-branch";
import { isFinished, shownStatus } from "@/services/idea-branches/shown-status";
import { directIdeasOfTasks } from "@/services/idea-branches/direct-idea";
import type { ResearchDb } from "@/services/research-eligibility.service";
import { findWaitingTasks } from "@/services/task-set.service";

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

export type TaskSetDelivery = {
  position: number;
  title: string;
  /** The task can't start yet: its set waits for the sets before it. */
  waiting: boolean;
};

export type IdeaBranchDelivery = {
  mode: "idea_branch";
  /** The idea's branch, the same in every repository. A later set of tasks has a branch of its own. */
  branch: string;
  /** The task's temporary branch for unfinished work; null for an idea. */
  taskBranch: string | null;
  /** Every repository of the idea. One that is not listed yet has `target: "idea_branch"` and no pull request. */
  repositories: RepositoryDelivery[];
  /** The set of the task. Left out for a task without a set and for an idea. */
  taskSet?: TaskSetDelivery;
};

export type Delivery = { mode: "own_pr" } | IdeaBranchDelivery;

const OWN_PR: Delivery = { mode: "own_pr" };

/** Its own prefix: git cannot hold both `idea/x` and `idea/x/task`. */
export const taskBranchName = (taskUuid: string): string => `chorus-task/${taskUuid}`;

type SetOfTask = { position: number; title: string; task: Parameters<typeof findWaitingTasks>[2][number] };
type IdeaBranchOfTask = { ideaUuid: string; branch: string; taskBranch: string; set: SetOfTask | null };

/**
 * The idea's branch, or the branch of the task's set, and the task's temporary branch, when the task's work goes to the idea's branch. null: it gets a pull request of its own.
 * The idea is the task's direct idea, found as the branch records find it: its own link, else the first input idea of its proposal.
 * A design task is planning work, so it has no commits to deliver there.
 * An idea in another project than the task does not count: the reader of the task may not see that project, and a record there is refused.
 */
export async function ideaBranchOfTask(companyUuid: string, taskUuid: string, db: ResearchDb = prisma): Promise<IdeaBranchOfTask | null> {
  const task = await db.task.findFirst({
    where: { uuid: taskUuid, companyUuid, isDesign: false },
    select: { uuid: true, projectUuid: true, ideaUuid: true, proposalUuid: true, status: true, taskSetUuid: true },
  });
  if (!task) return null;
  const ideaUuid = (await directIdeasOfTasks(db, companyUuid, [task])).get(task.uuid);
  if (!ideaUuid) return null;
  const branch = await branchOfIdea(db, companyUuid, ideaUuid, task.projectUuid);
  if (!branch) return null;
  const row = task.taskSetUuid
    ? await db.taskSet.findFirst({ where: { uuid: task.taskSetUuid, companyUuid }, select: { position: true, title: true } })
    : null;
  return { ideaUuid, branch: row ? setBranchName(branch, row.position) : branch, taskBranch: taskBranchName(taskUuid), set: row && { ...row, task } };
}

/** Where pull requests are looked for: an idea and one branch, the idea's own or the one of a set. */
type Destination = { ideaUuid: string; branch: string };
/** A branch name holds no space, so the two parts can't run into each other. */
const destinationKey = ({ ideaUuid, branch }: Destination): string => `${ideaUuid} ${branch}`;

/**
 * Where work goes in each repository of an idea, oldest repository first, for every destination asked for, by `destinationKey`.
 * Only pull requests on the destination's branch count, the idea's branch or the one of a set:
 *
 * | pull requests on the branch             | target      | pullRequestUrl |
 * | none, with or without a branch record   | idea_branch | null           |
 * | one that is not merged or closed        | idea_branch | that one       |
 * | one merged, and none still open         | own_pr      | the merged one |
 * | only closed ones                        | idea_branch | null           |
 *
 * A pull request whose status is not known yet counts as open. The newest one wins among several of a kind.
 */
async function repositoriesOf(db: ResearchDb, companyUuid: string, destinations: Destination[]): Promise<Map<string, RepositoryDelivery[]>> {
  const result = new Map<string, RepositoryDelivery[]>();
  if (!destinations.length) return result;
  const [repositories, connected] = await Promise.all([
    db.ideaRepository.findMany({
      where: { companyUuid, ideaUuid: { in: [...new Set(destinations.map(({ ideaUuid }) => ideaUuid))] } },
      orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
      include: {
        branches: {
          where: { branch: { in: [...new Set(destinations.map(({ branch }) => branch))] }, prNumber: { not: null } },
          orderBy: [{ createdAt: "desc" }, { uuid: "desc" }],
        },
      },
    }),
    connectedGitHosts(companyUuid, db),
  ]);
  for (const destination of destinations) {
    const key = destinationKey(destination);
    if (result.has(key)) continue;
    result.set(key, repositories.filter((repository) => repository.ideaUuid === destination.ideaUuid).map((repository) => {
      const pullRequests = repository.branches.filter((row) => row.branch === destination.branch).map((row) => ({
        url: row.prUrl, status: shownStatus(row, { connected: connected.has(repository.hostId) }).status,
      }));
      const open = pullRequests.find((pullRequest) => !isFinished(pullRequest));
      const merged = pullRequests.find(({ status }) => status === "merged");
      const used = open ?? merged;
      return {
        repository: repository.repo,
        target: !open && merged ? "own_pr" as const : "idea_branch" as const,
        pullRequestUrl: used?.url ?? null,
        status: used?.status ?? null,
      };
    }));
  }
  return result;
}

const repositoriesOfOne = async (db: ResearchDb, companyUuid: string, destination: Destination): Promise<RepositoryDelivery[]> =>
  (await repositoriesOf(db, companyUuid, [destination])).get(destinationKey(destination)) ?? [];

/** Where the work of a task goes. A task that does not exist gets `own_pr`: the caller has checked access to the task. */
export async function getTaskDelivery(companyUuid: string, taskUuid: string, db: ResearchDb = prisma): Promise<Delivery> {
  const found = await ideaBranchOfTask(companyUuid, taskUuid, db);
  if (!found) return OWN_PR;
  const { ideaUuid, branch, taskBranch, set } = found;
  const repositories = await repositoriesOfOne(db, companyUuid, { ideaUuid, branch });
  if (!set) return { mode: "idea_branch", branch, taskBranch, repositories };
  const waiting = (await findWaitingTasks(db, companyUuid, [set.task])).has(taskUuid);
  return { mode: "idea_branch", branch, taskBranch, repositories, taskSet: { position: set.position, title: set.title, waiting } };
}

/** Where the work of an idea's tasks goes, for a wake that starts the whole idea. It names no temporary branch. */
export async function getIdeaDelivery(companyUuid: string, ideaUuid: string, db: ResearchDb = prisma): Promise<Delivery> {
  const branch = await branchOfIdea(db, companyUuid, ideaUuid);
  if (!branch) return OWN_PR;
  return { mode: "idea_branch", branch, taskBranch: null, repositories: await repositoriesOfOne(db, companyUuid, { ideaUuid, branch }) };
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
 * and the recipient has the task, or the idea for Start Development and Yolo: only that agent may push. A review request, a design task, a finished
 * task and every other wake are left out, so they stay as they were before delivery existed.
 *
 * Never throws. When the answer can't be worked out, the wake goes without it and the agent reads `delivery` from the task.
 */
export async function wakeDeliveries(
  companyUuid: string,
  agentUuid: string,
  wakes: WakeRef[],
  taskRelink?: { taskUuid: string; ideaUuid: string | null },
): Promise<Map<string, IdeaBranchDelivery>> {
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
        where: { companyUuid, uuid: { in: taskUuids }, isDesign: false, status: { notIn: FINISHED_TASK_STATUSES } },
        select: { ...select, ideaUuid: true, proposalUuid: true, projectUuid: true, status: true, taskSetUuid: true },
      }) : [],
      ideaUuids.length ? prisma.idea.findMany({ where: { companyUuid, uuid: { in: ideaUuids } }, select }) : [],
    ]);
    const isAssigned = await assignmentFilter(companyUuid, agentUuid, [...tasks, ...ideas]);
    const assignedTasks = tasks.filter(isAssigned).map(task =>
      task.uuid === taskRelink?.taskUuid ? { ...task, ideaUuid: taskRelink.ideaUuid } : task);
    const assignedIdeas = ideas.filter(isAssigned);
    const directIdeas = await directIdeasOfTasks(prisma, companyUuid, assignedTasks);
    const candidateUuids = [...new Set([...assignedIdeas.map(({ uuid }) => uuid), ...[...directIdeas.values()].filter(uuid => uuid !== null)])];
    const branches = await branchesOfIdeas(prisma, companyUuid, candidateUuids);
    // A later set of the idea's tasks has a branch of its own, and its tasks may still have to wait.
    const setUuids = [...new Set(assignedTasks.flatMap(({ taskSetUuid }) => taskSetUuid ? [taskSetUuid] : []))];
    const sets = new Map((setUuids.length ? await prisma.taskSet.findMany({
      where: { companyUuid, uuid: { in: setUuids } }, select: { uuid: true, position: true, title: true },
    }) : []).map((set) => [set.uuid, set]));
    const waiting = await findWaitingTasks(prisma, companyUuid, assignedTasks);
    const destinations = new Map<string, Destination & { projectUuid: string; taskBranch: string | null; taskSet?: TaskSetDelivery }>();
    for (const { uuid } of assignedIdeas) {
      const found = branches.get(uuid);
      if (found) destinations.set(`idea:${uuid}`, { ideaUuid: uuid, ...found, taskBranch: null });
    }
    for (const task of assignedTasks) {
      const ideaUuid = directIdeas.get(task.uuid);
      if (!ideaUuid) continue;
      const found = branches.get(ideaUuid);
      if (found?.projectUuid !== task.projectUuid) continue;
      const set = task.taskSetUuid ? sets.get(task.taskSetUuid) : undefined;
      destinations.set(`task:${task.uuid}`, {
        ideaUuid, projectUuid: found.projectUuid, branch: set ? setBranchName(found.branch, set.position) : found.branch, taskBranch: taskBranchName(task.uuid),
        ...(set && { taskSet: { position: set.position, title: set.title, waiting: waiting.has(task.uuid) } }),
      });
    }
    const repositories = await repositoriesOf(prisma, companyUuid, [...destinations.values()]);
    for (const [key, destination] of destinations) {
      const { projectUuid, branch, taskBranch, taskSet } = destination;
      deliveries.set(key, {
        projectUuid,
        delivery: { mode: "idea_branch", branch, taskBranch, repositories: repositories.get(destinationKey(destination)) ?? [], ...(taskSet && { taskSet }) },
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
export async function wakeDelivery(
  companyUuid: string,
  agentUuid: string,
  wake: Omit<WakeRef, "key">,
  taskIdeaUuid?: string | null,
): Promise<IdeaBranchDelivery | null> {
  const taskRelink = wake.entityType === "task" && taskIdeaUuid !== undefined
    ? { taskUuid: wake.entityUuid, ideaUuid: taskIdeaUuid }
    : undefined;
  return (await wakeDeliveries(companyUuid, agentUuid, [{ ...wake, key: "wake" }], taskRelink)).get("wake") ?? null;
}

type StoredWake = Pick<Notification,
  "uuid" | "action" | "entityType" | "entityUuid" | "projectUuid" | "isReviewRequest" |
  "actorType" | "actorUuid" | "actorName" | "message" | "createdAt">;

const LEGACY_TASK_REVIEW_HEADING = "Team review request — task, round ";
const LEGACY_TASK_REVIEW = new RegExp(
  `\\)\\n(?:Review request ID: [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\n)?` +
  `Reviewer protocol: load your host's installed task-reviewer instructions\\nReviewer: ${MENTION_MARKER_SOURCE}\\n`,
  "i",
);

/** Older writers did not store the review flag. Resolve their previews against the original comment mentions. */
async function legacyReviewNotifications(companyUuid: string, agentUuid: string, notifications: StoredWake[]): Promise<Set<string>> {
  const candidates = notifications.flatMap(n => {
    if (n.isReviewRequest !== null || n.action !== "mentioned" || n.actorType !== "agent" || n.entityType !== "task") return [];
    const prefix = `${n.actorName} mentioned you: "`;
    if (!n.message.startsWith(prefix) || !n.message.endsWith('"')) return [];
    const snippet = n.message.slice(prefix.length, -1);
    const heading = /^Team review request — task, round [0-9]+\n/.exec(snippet);
    if (!heading || !snippet.startsWith(`Target: task ${n.entityUuid} (`, heading[0].length)) return [];
    return [{ ...n, snippet }];
  });
  if (!candidates.length) return new Set();

  const taskUuids = [...new Set(candidates.map(n => n.entityUuid))];
  const actorUuids = [...new Set(candidates.map(n => n.actorUuid))];
  const latest = new Date(Math.max(...candidates.map(n => n.createdAt.getTime())));
  const mentions = await prisma.$queryRaw<Array<{ targetUuid: string; authorUuid: string; content: string; mentionedAt: Date }>>`
    SELECT c."targetUuid", c."authorUuid", c.content, m."createdAt" AS "mentionedAt"
    FROM "Mention" AS m
    JOIN "Comment" AS c ON c.uuid = m."sourceUuid" AND c."companyUuid" = m."companyUuid" AND c."authorUuid" = m."actorUuid"
    WHERE m."companyUuid" = ${companyUuid} AND m."sourceType" = 'comment'
      AND m."mentionedType" = 'agent' AND m."mentionedUuid" = ${agentUuid}
      AND m."actorType" = 'agent' AND m."createdAt" <= ${latest}
      AND c."targetType" = 'task' AND c."authorType" = 'agent'
      AND c."targetUuid" = ANY(${taskUuids}::text[]) AND c."authorUuid" = ANY(${actorUuids}::text[])
      AND c.content LIKE ${LEGACY_TASK_REVIEW_HEADING + "%"}
    ORDER BY m."createdAt" DESC, m.id DESC`;

  const key = (target: string, actor: string, snippet: string) => JSON.stringify([target, actor, snippet]);
  const sources = new Map<string, Array<{ mentionedAt: Date; review: boolean }>>();
  for (const mention of mentions) {
    const match = key(mention.targetUuid, mention.authorUuid, mentionContextSnippet(mention.content));
    const copies = sources.get(match) ?? [];
    const reviewer = LEGACY_TASK_REVIEW.exec(mention.content);
    copies.push({ mentionedAt: mention.mentionedAt, review: reviewer?.[2] === "agent" && reviewer[3] === agentUuid });
    sources.set(match, copies);
  }

  return new Set(candidates.flatMap(n => {
    // A later ordinary mention can share the same preview with an older review.
    const source = sources.get(key(n.entityUuid, n.actorUuid, n.snippet))?.find(m => m.mentionedAt <= n.createdAt);
    return source?.review ? [n.uuid] : [];
  }));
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
    const candidates = notifications.filter(({ action, entityType, isReviewRequest }) =>
      !isReviewRequest && isWake(action) && (entityType === "task" || (entityType === "idea" && IDEA_DELIVERY_ACTIONS.has(action))),
    );
    const legacyReviews = await legacyReviewNotifications(companyUuid, agentUuid, candidates);
    const wakes = candidates.filter(({ uuid }) => !legacyReviews.has(uuid));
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
