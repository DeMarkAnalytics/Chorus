// What the screens show of the sets of an approved proposal: the idea's page, the task panel and the Kanban's refused move.
// `task-set.service.ts` decides every state. This adds names, statuses as "Branches and PRs" shows them, and what the viewer may see.
import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { HIDDEN_TASK_LINK, type HiddenTaskLink } from "@/lib/task-links";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import type { AuthContext } from "@/types/auth";
import { shownPullRequest, type PullRequestLabel } from "@/services/idea-branches/shown-pull-request";
import { branchViews, type BranchView } from "@/services/idea-branches/view.service";
import { directIdeaUuidOfProposal } from "@/services/lineage.service";
import { loadReviewGroups } from "@/services/pull-request-review.service";
import { hasTaskStarted } from "@/services/research-eligibility.service";
import { visibleLinkProjects } from "@/services/task-link-access.service";
import { evaluateSetsForView, taskWaits, type SetState } from "@/services/task-set.service";

/** An unfinished task of an earlier set. */
export interface AwaitedTaskView {
  uuid: string;
  title: string;
  status: string;
  setPosition: number;
}

/** A branch or pull request of an earlier set that isn't merged. */
export interface AwaitedPullRequestView {
  /** UUID of the branch record. */
  uuid: string;
  hostId: string;
  repository: string;
  branch: string;
  setPosition: number;
  /** null: a branch without a pull request. */
  pullRequest: { number: number; url: string | null } | null;
  /** As "Branches and PRs" shows it, with who reported it and when. */
  status: BranchView["status"];
  /** As "Branches and PRs" labels it; null: a pull request that tasks share, or none. */
  label: PullRequestLabel | null;
  /** It counts as closed without merging: the set keeps waiting until a pull request that replaces it is merged. */
  closed: boolean;
}

export interface TaskSetView {
  uuid: string;
  position: number;
  title: string;
  reason: string | null;
  state: SetState["state"];
  /** `finished`: done or closed. */
  taskCount: { finished: number; total: number };
  /** A task or record in a project that the viewer can't open is hidden. */
  waitingFor: { tasks: (AwaitedTaskView | HiddenTaskLink)[]; pullRequests: (AwaitedPullRequestView | HiddenTaskLink)[] };
  /** A person let the set start. */
  allowed: { by: { uuid: string; name: string | null }; reason: string; at: string } | null;
  /** It can start because every task of the earlier sets is finished and the recorded pull requests are merged. */
  earlierFinished: boolean;
  /** Its tasks are finished and its pull requests are merged, so no task can move into it. */
  isMerged: boolean;
}

export interface IdeaTaskSets {
  /** null: no proposal of the idea has sets. */
  proposalUuid: string | null;
  sets: TaskSetView[];
}

export interface TaskSetOfTask {
  /** The idea whose page lists the sets, with its project; null when the viewer can't open that project or the proposal's. */
  idea: { uuid: string; projectUuid: string } | null;
  /** The task's own set. */
  set: TaskSetView;
  /** Every set of the proposal, in order, for the menu that moves the task. */
  sets: Pick<TaskSetView, "uuid" | "position" | "title" | "isMerged">[];
  /** Work on the task has started, so it never waits and can't move to another set. */
  hasStarted: boolean;
  /** The task can't start yet: its set waits and it hasn't started. */
  waits: boolean;
}

/** The sets of a proposal as this viewer sees them. `ownProjectUuid`: the project that the caller has checked access to. */
async function viewsOf(auth: AuthContext, proposalUuid: string, ownProjectUuid: string): Promise<TaskSetView[]> {
  const { companyUuid } = auth;
  const sets = await evaluateSetsForView(prisma, proposalUuid);
  if (!sets.length) return [];
  const awaited = sets.flatMap(({ waitingFor }) => [...waitingFor.tasks, ...waitingFor.pullRequests]);
  const visible = await visibleLinkProjects(auth, [ownProjectUuid], awaited.map(({ projectUuid }) => projectUuid));
  const recordUuids = [...new Set(sets.flatMap(({ waitingFor }) => waitingFor.pullRequests).filter(({ projectUuid }) => visible.has(projectUuid)).map(({ uuid }) => uuid))];
  const rows = recordUuids.length
    ? await prisma.ideaBranch.findMany({ where: { companyUuid, uuid: { in: recordUuids } }, include: { repository: true } }) : [];
  const [records, groups, people] = await Promise.all([
    branchViews(companyUuid, rows),
    Promise.all([...new Set(rows.map(({ repository }) => repository.ideaUuid))].map((ideaUuid) => loadReviewGroups(prisma, companyUuid, ideaUuid))),
    batchResolveActorIdentities(companyUuid, sets.flatMap(({ allowed }) => (allowed?.byUuid ? [{ type: "user", uuid: allowed.byUuid }] : []))),
  ]);
  const recordOf = new Map(records.map((record) => [record.uuid, record]));
  const shared = new Set(groups.flat().flatMap((group) => group.records.map(({ uuid }) => uuid)));

  return sets.map(({ set, state, taskCount, waitingFor, allowed, isMerged, canWait }): TaskSetView => ({
    ...set, state, taskCount, isMerged,
    waitingFor: {
      tasks: waitingFor.tasks.map(({ uuid, title, status, setPosition, projectUuid }) =>
        (visible.has(projectUuid) ? { uuid, title, status, setPosition } : HIDDEN_TASK_LINK)),
      pullRequests: waitingFor.pullRequests.map((awaitedRecord): AwaitedPullRequestView | HiddenTaskLink => {
        const record = recordOf.get(awaitedRecord.uuid);
        // Removed since the sets were read: the next reload leaves it out.
        if (!record) return HIDDEN_TASK_LINK;
        return {
          uuid: record.uuid, hostId: record.repository.hostId, repository: record.repository.repo, branch: record.branch,
          setPosition: awaitedRecord.setPosition,
          pullRequest: record.pullRequest && { number: record.pullRequest.number, url: record.pullRequest.url },
          status: record.status,
          label: shared.has(record.uuid) ? null : shownPullRequest(record).label,
          closed: awaitedRecord.status === "closed",
        };
      }),
    },
    allowed: allowed && { by: { uuid: allowed.byUuid, name: people.get(`user:${allowed.byUuid}`)?.name ?? null }, reason: allowed.reason, at: allowed.at },
    earlierFinished: canWait && set.position > 1 && state === "can_start" && !allowed,
  }));
}

const noSets = (): IdeaTaskSets => ({ proposalUuid: null, sets: [] });

/**
 * The sets of an idea's tasks, in order. An idea is the first input idea of its proposal, and only one proposal of an idea can
 * have sets. The caller has checked access to the idea. A viewer who can't open the proposal's project gets no sets.
 */
export async function listIdeaTaskSets(auth: AuthContext, ideaUuid: string): Promise<IdeaTaskSets> {
  const { companyUuid } = auth;
  const proposals = await prisma.proposal.findMany({
    where: { companyUuid, inputType: "idea", inputUuids: { array_contains: [ideaUuid] }, taskSets: { some: { status: "active" } } },
    orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
    select: { uuid: true, projectUuid: true, inputType: true, inputUuids: true },
  });
  const proposal = proposals.find((candidate) => directIdeaUuidOfProposal(candidate) === ideaUuid);
  if (!proposal) return noSets();
  // A proposal can be in another project than its idea. The caller checked the idea's project only.
  const idea = await prisma.idea.findFirst({ where: { uuid: ideaUuid, companyUuid }, select: { projectUuid: true } });
  const visible = await visibleLinkProjects(auth, [idea?.projectUuid], [proposal.projectUuid]);
  if (!visible.has(proposal.projectUuid)) return noSets();
  return { proposalUuid: proposal.uuid, sets: await viewsOf(auth, proposal.uuid, proposal.projectUuid) };
}

/**
 * The set of a task with what it waits for, or null for a task without a set. The caller has checked access to the task.
 * Who can open the task sees its set, as the refusal to start it names the set too; what the set waits for is hidden per project.
 */
export async function getTaskSetOfTask(auth: AuthContext, taskUuid: string): Promise<TaskSetOfTask | null> {
  const { companyUuid } = auth;
  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid, companyUuid }, select: { uuid: true, companyUuid: true, projectUuid: true, status: true, taskSetUuid: true },
  });
  if (!task?.taskSetUuid) return null;
  const row = await prisma.taskSet.findFirst({
    where: { uuid: task.taskSetUuid, companyUuid, status: "active" },
    select: { proposal: { select: { uuid: true, projectUuid: true, inputType: true, inputUuids: true } } },
  });
  if (!row) return null;
  const { proposal } = row;
  const ideaUuid = directIdeaUuidOfProposal(proposal);
  const idea = ideaUuid ? await prisma.idea.findFirst({ where: { uuid: ideaUuid, companyUuid }, select: { uuid: true, projectUuid: true } }) : null;
  const [sets, hasStarted, visible] = await Promise.all([
    viewsOf(auth, proposal.uuid, task.projectUuid),
    hasTaskStarted(prisma, task),
    // The idea and the proposal can each be in another project than the task. The caller checked the task's project only.
    visibleLinkProjects(auth, [task.projectUuid], idea ? [idea.projectUuid, proposal.projectUuid] : []),
  ]);
  const set = sets.find(({ uuid }) => uuid === task.taskSetUuid);
  if (!set) return null;
  return {
    // The idea's page lists the sets only for a viewer who can open the proposal's project too.
    idea: idea && visible.has(idea.projectUuid) && visible.has(proposal.projectUuid) ? idea : null,
    set,
    sets: sets.map(({ uuid, position, title, isMerged }) => ({ uuid, position, title, isMerged })),
    hasStarted,
    waits: taskWaits(set, hasStarted),
  };
}

/** A dependency that a refused move would break. `title` is null for a task that the viewer can't open. */
export interface BrokenOrder {
  /** `dependent`: that task depends on the moved one. `dependency`: the moved task depends on that one. */
  kind: "dependent" | "dependency";
  title: string | null;
  /** The position of that task's set. */
  position: number | null;
}

/**
 * A refused move with what a screen needs to say why: for `TASK_SET_ORDER`, the title and set of each task on the other side of
 * a dependency that the move would break. Any other error is returned as it is.
 */
export async function describeMoveRefusal(auth: AuthContext, taskUuid: string, error: unknown): Promise<unknown> {
  if (!(error instanceof ApiError) || error.code !== "TASK_SET_ORDER") return error;
  const pairs = (error.details as { dependencies?: { taskUuid: string; dependsOnUuid: string }[] } | undefined)?.dependencies ?? [];
  const others = pairs.map((pair) => (pair.dependsOnUuid === taskUuid
    ? { kind: "dependent" as const, uuid: pair.taskUuid }
    : { kind: "dependency" as const, uuid: pair.dependsOnUuid }));
  const { companyUuid } = auth;
  const [moved, tasks] = await Promise.all([
    prisma.task.findFirst({ where: { uuid: taskUuid, companyUuid }, select: { projectUuid: true } }),
    prisma.task.findMany({
      where: { companyUuid, uuid: { in: others.map(({ uuid }) => uuid) } }, select: { uuid: true, title: true, projectUuid: true, taskSetUuid: true },
    }),
  ]);
  const [visible, sets] = await Promise.all([
    visibleLinkProjects(auth, [moved?.projectUuid], tasks.map((task) => task.projectUuid)),
    prisma.taskSet.findMany({
      where: { companyUuid, uuid: { in: tasks.flatMap((task) => task.taskSetUuid ?? []) } }, select: { uuid: true, position: true },
    }),
  ]);
  const breaks: BrokenOrder[] = others.map(({ kind, uuid }) => {
    const task = tasks.find((candidate) => candidate.uuid === uuid);
    return {
      kind,
      title: task && visible.has(task.projectUuid) ? task.title : null,
      position: sets.find((set) => set.uuid === task?.taskSetUuid)?.position ?? null,
    };
  });
  const described = new ApiError(error.code, error.message, error.status, { dependencies: pairs, breaks });
  // Keep titles out of logs that print an error's enumerable fields, as `TaskSetWaitingError` does.
  Object.defineProperty(described, "details", { enumerable: false });
  return described;
}
