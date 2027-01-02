import { prisma } from "@/lib/prisma";
import { isAgent } from "@/lib/auth";
import { visibleTaskLinks } from "@/lib/task-links";
import type { TaskBlock, TaskBlockActor, TaskBlockPullRequest } from "@/lib/task-block";
import { compareTaskPriority } from "@/lib/task-pickup-order";
import type { AuthContext } from "@/types/auth";
import { findOwnerIdeaRunTasks, findTaskWorkers, type AgentQueue, type QueueEntry } from "./agent-queue.service";
import { loadAssigneeInstances } from "./assignee-access.service";
import type { BlockingTask } from "./dependency-blockers.service";
import { getTaskQuestionAndApprovalGates, getTaskRequesters, verificationTaskSelect, type HumanGate, type HumanGateKind } from "./human-gates.service";
import { awaitsDesignApproval, submissionTimes } from "./human-gate-rules";
import { getManualBlockers } from "./manual-blockers.service";
import { accessibleProjectUuids } from "./project-access.service";
import { taskBlockSelect } from "./task-block-fields";
import { FINISHED_TASK_STATUSES } from "./task-completion";
import { loadBlockerNotes } from "./blocker-agent-notes.service";

export type AgentNote =
  | { kind: "offline"; since: string }
  | { kind: "limit"; until: string }
  | { kind: "stopped"; at: string };

type Actor = Pick<TaskBlockActor, "type" | "uuid" | "name">;
export type BlockerActor = Actor & { note: AgentNote | null };
type Item = HumanGate["item"];
type HeldTask = Omit<Item, "type"> & { priority: string };

export interface BlockerToClear {
  key: string;
  kind: "task" | "manual_block" | HumanGateKind;
  item: Item;
  taskState: "ready" | "in_progress" | null;
  actors: BlockerActor[];
  unassigned: boolean;
  outsideChorus?: true;
  reason: string | null;
  until: string | null;
  setBy: Actor | null;
  /** Of a `manual_block`: the pull request whose merge clears it. */
  pullRequest: TaskBlockPullRequest | null;
  questionCount: number | null;
  since: string;
  holdsUp: HeldTask[];
  highestPriority: string | null;
}

export interface BlockerGroup {
  who: "you" | "people" | "agent" | "nobody" | "outside";
  actors: BlockerActor[];
  blockers: BlockerToClear[];
}

interface TargetFacts {
  status: string;
  isPrerequisite: boolean;
  owner: Actor | null;
  ownerAgentUuid?: string;
  requesters: Actor[];
  workingAgents: string[];
  ownerIdeaRun: boolean;
  gates: HumanGate[];
  block?: TaskBlock;
  reviewedSince: string;
  awaitsDesignApproval: boolean;
}

interface LoadedBlockers {
  targets: ReadonlyMap<string, TargetFacts>;
  dependencySince: ReadonlyMap<string, string>;
  visible: ReadonlySet<string>;
}

const dependencyKey = (taskUuid: string, blockingUuid: string) => `${taskUuid}:${blockingUuid}`;
const actorKey = ({ type, uuid }: Actor) => `${type}:${uuid}`;
function queueEntries(queue: AgentQueue, visible: ReadonlySet<string>) {
  const entries: QueueEntry[] = [...queue.now, ...queue.inProgress, ...queue.nextUp];
  return entries.filter((entry): entry is QueueEntry & { title: string } =>
    entry.title !== null && visible.has(entry.projectUuid));
}

type FollowMode = "normal" | "cycle" | "gates_only";
type DependencyTarget = { direct: BlockingTask; target: BlockingTask; mode: FollowMode };

function dependencyTargets(entry: QueueEntry, visible: ReadonlySet<string>) {
  return entry.blockers.flatMap<DependencyTarget>((blocker) => {
    if (blocker.kind !== "dependency" || !("clearFirst" in blocker) || !visible.has(blocker.task.projectUuid)) return [];
    const { task, clearFirst } = blocker;
    if (task.state !== "waiting") return [{ direct: task, target: task, mode: "normal" }];
    if (!clearFirst.length) return [{ direct: task, target: task, mode: "cycle" }];
    return [
      { direct: task, target: task, mode: "gates_only" },
      ...visibleTaskLinks(clearFirst).filter((target) => visible.has(target.projectUuid))
        .map<DependencyTarget>((target) => ({ direct: task, target, mode: "normal" })),
    ];
  });
}

function verificationIsActive(facts: TargetFacts) {
  return facts.workingAgents.some((uuid) => uuid !== facts.ownerAgentUuid);
}

function comparePriority(a: string | null, b: string | null) {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return compareTaskPriority(a, b);
}

function compareRows(a: BlockerToClear, b: BlockerToClear) {
  return comparePriority(a.highestPriority, b.highestPriority) ||
    a.since.localeCompare(b.since) || a.key.localeCompare(b.key);
}

const groupOrder: BlockerGroup["who"][] = ["you", "people", "agent", "nobody", "outside"];

export function groupBlockers(rows: BlockerToClear[], viewer: Pick<AuthContext, "type" | "actorUuid">): BlockerGroup[] {
  const groups = new Map<string, BlockerGroup>();
  // Iterating in row order also orders groups of the same kind by their first row.
  for (const row of [...rows].sort(compareRows)) {
    const actors = [...row.actors].sort((a, b) => a.name.localeCompare(b.name) || actorKey(a).localeCompare(actorKey(b)));
    const who = actors.some((actor) => actor.uuid === viewer.actorUuid && actor.type === viewer.type) ? "you"
      : !actors.length ? (row.kind === "manual_block" && row.outsideChorus ? "outside" : "nobody")
      : actors.every((actor) => actor.type === "agent") ? "agent" : "people";
    const individuals = who === "people" || who === "agent";
    const key = individuals ? actors.map(actorKey).sort().join(",") : who;
    const group = groups.get(key) ?? {
      who,
      actors: individuals ? actors.map((actor) => ({ ...actor, note: null })) : [],
      blockers: [],
    };
    group.blockers.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => groupOrder.indexOf(a.who) - groupOrder.indexOf(b.who));
}

export function collectBlockers(queue: AgentQueue, { targets, visible, dependencySince }: LoadedBlockers): BlockerToClear[] {
  const rows = new Map<string, { row: BlockerToClear; held: Map<string, HeldTask> }>();
  type Draft = Pick<BlockerToClear, "kind" | "item" | "since"> &
    Partial<Pick<BlockerToClear, "reason" | "until" | "setBy" | "pullRequest" | "taskState" | "unassigned" | "questionCount" | "outsideChorus">>;

  function add(uuid: string, draft: Draft, actors: Actor[], holding?: HeldTask) {
    if (!visible.has(draft.item.projectUuid)) return;
    const target = draft.item.type === "task" ? targets.get(draft.item.uuid) : undefined;
    // Review takes precedence once a submitted prerequisite can actually be verified.
    if (target?.isPrerequisite && target.status === "to_verify" && !target.awaitsDesignApproval &&
      draft.kind !== "verification") return;
    const key = `${draft.kind}:${uuid}`;
    let current = rows.get(key);
    if (!current) {
      current = { row: {
        key, taskState: null, unassigned: false, reason: null, until: null, setBy: null, pullRequest: null, questionCount: null,
        ...draft, actors: [...new Map(actors.map(({ type, uuid, name }) => [
          actorKey({ type, uuid, name }), { type, uuid, name, note: null },
        ])).values()], holdsUp: [], highestPriority: null,
      }, held: new Map() };
      rows.set(key, current);
    }
    if (draft.since < current.row.since) current.row.since = draft.since;
    if (holding) current.held.set(holding.uuid, holding);
  }

  function addGate(gate: HumanGate, holding?: HeldTask) {
    const { kind, item, since, questionCount } = gate;
    const target = item.type === "task" ? targets.get(item.uuid) : undefined;
    const resolved = kind === "questions"
      ? target?.gates.find((candidate) => candidate.uuid === gate.uuid && candidate.kind === kind)
      : undefined;
    add(gate.uuid, { kind, item, since, questionCount }, resolved?.waitingFor ?? gate.waitingFor, holding);
  }

  function addFlag(item: Item, { waitingOn, waitingOnUnavailable, reason, since, until, setBy, pullRequest }: TaskBlock, holding: HeldTask) {
    add(item.uuid, {
      kind: "manual_block", item, reason, since, until, setBy, pullRequest,
      ...(!waitingOn && !waitingOnUnavailable && { outsideChorus: true }),
    }, waitingOn ? [waitingOn] : [], holding);
  }

  function follow(target: BlockingTask, since: string, holding: HeldTask, mode: FollowMode) {
    const facts = targets.get(target.uuid);
    if (!facts || FINISHED_TASK_STATUSES.includes(facts.status)) return;
    const item: Item = { type: "task", uuid: target.uuid, projectUuid: target.projectUuid, title: target.title };
    if (facts.status === "to_verify" && !facts.awaitsDesignApproval) {
      if (mode !== "gates_only" && !verificationIsActive(facts)) {
        add(item.uuid, { kind: "verification", item, since: facts.reviewedSince }, target.reviewers ?? [], holding);
      }
      return;
    }
    if (!facts.awaitsDesignApproval && (facts.workingAgents.length || facts.ownerIdeaRun)) return;
    if (facts.gates.length || facts.block) {
      for (const gate of facts.gates) addGate(gate, holding);
      if (facts.block) addFlag(item, facts.block, holding);
      return;
    }
    if (facts.awaitsDesignApproval || mode === "gates_only" || (facts.owner?.type === "agent" && facts.owner.uuid === queue.agent.uuid)) return;
    add(item.uuid, {
      kind: "task", item, since, taskState: mode !== "cycle" && facts.status === "in_progress" ? "in_progress" : "ready",
      unassigned: facts.owner === null,
    }, facts.owner ? [facts.owner] : facts.requesters, holding);
  }

  for (const entry of queueEntries(queue, visible)) {
    const { taskUuid: uuid, projectUuid, title, priority } = entry;
    const holding = { uuid, projectUuid, title, priority };
    for (const blocker of entry.blockers) {
      if (blocker.kind === "manual_block") {
        if ("block" in blocker) addFlag({ type: "task", uuid, projectUuid, title }, blocker.block, holding);
      } else if (blocker.kind !== "dependency") {
        addGate(blocker, holding);
      }
    }
    for (const { direct, target, mode } of dependencyTargets(entry, visible)) {
      const since = dependencySince.get(dependencyKey(uuid, direct.uuid));
      if (since) follow(target, since, holding, mode);
    }
  }
  for (const gate of queue.waiting) {
    if (gate.kind === "verification") {
      const facts = targets.get(gate.item.uuid);
      if (!facts || facts.status !== "to_verify" || facts.awaitsDesignApproval || verificationIsActive(facts)) continue;
    }
    addGate(gate);
  }

  return [...rows.values()].map(({ row, held }) => {
    const holdsUp = [...held.values()];
    const highestPriority = holdsUp.reduce<string | null>((best, task) =>
      comparePriority(task.priority, best) < 0 ? task.priority : best, null);
    return { ...row, holdsUp, highestPriority };
  });
}

async function loadTargets(companyUuid: string, queue: AgentQueue, visible: ReadonlySet<string>, now: Date) {
  const entries = queueEntries(queue, visible);
  const dependencies = entries.flatMap((entry) => dependencyTargets(entry, visible).map(({ target }) => target));
  const targetUuids = [...new Set([
    ...dependencies.map((task) => task.uuid),
    ...queue.waiting.filter((gate) => gate.kind === "verification" && visible.has(gate.item.projectUuid)).map((gate) => gate.item.uuid),
  ])];
  const targetByUuid = new Map(dependencies.map((task) => [task.uuid, task]));
  const [tasks, edges] = await Promise.all([
    targetUuids.length ? prisma.task.findMany({
      where: { companyUuid, projectUuid: { in: [...visible] }, uuid: { in: targetUuids } },
      select: { ...verificationTaskSelect, status: true, updatedAt: true, ...taskBlockSelect },
    }) : [],
    dependencies.length ? prisma.taskDependency.findMany({
      where: { taskUuid: { in: entries.map((task) => task.taskUuid) }, dependsOnUuid: { in: targetUuids },
        task: { companyUuid, projectUuid: { in: [...visible] } } },
      select: { taskUuid: true, dependsOnUuid: true, createdAt: true, task: { select: { assignedAt: true, createdAt: true } } },
    }) : [],
  ]);
  const dependencySince = new Map(edges.map(({ taskUuid, dependsOnUuid, task, createdAt }) => [
    dependencyKey(taskUuid, dependsOnUuid), new Date(Math.max(createdAt.getTime(), (task.assignedAt ?? task.createdAt).getTime())).toISOString(),
  ]));
  const instances = await loadAssigneeInstances(companyUuid, null, tasks);
  const agentOwners = new Map(tasks.flatMap((task) => {
    const uuid = task.assigneeType === "agent" ? task.assigneeUuid
      : task.assigneeType === "agent_instance" && task.assigneeUuid ? instances.get(task.assigneeUuid)?.info.agentUuid : null;
    return uuid ? [[task.uuid, uuid] as const] : [];
  }));
  const nonReview = tasks.filter((task) => task.status !== "to_verify");
  const reviewUuids = tasks.filter((task) => task.status === "to_verify").map((task) => task.uuid);
  const designProposals = [...new Set(tasks.flatMap((task) =>
    task.status === "to_verify" && task.isDesign && task.proposalUuid ? [task.proposalUuid] : [],
  ))];
  const pendingDesigns = (async () => {
    if (!designProposals.length) return new Set<string>();
    const proposals = await prisma.proposal.findMany({
      where: { companyUuid, uuid: { in: designProposals } },
      select: { uuid: true, status: true },
    });
    const proposalStatus = new Map(proposals.map(({ uuid, status }) => [uuid, status]));
    return new Set(tasks.filter((task) => task.status === "to_verify" && task.proposalUuid &&
      awaitsDesignApproval(task.isDesign, proposalStatus.get(task.proposalUuid))).map((task) => task.uuid));
  })();
  const gateTargets = pendingDesigns.then((pending) =>
    [...nonReview, ...tasks.filter((task) => pending.has(task.uuid) && targetByUuid.has(task.uuid))]);
  const [workers, ideaRuns, gates, flags, requesters, activity, pending] = await Promise.all([
    findTaskWorkers(companyUuid, tasks.map((task) => task.uuid), now),
    findOwnerIdeaRunTasks(companyUuid, nonReview, agentOwners, now),
    gateTargets.then((targets) => getTaskQuestionAndApprovalGates(companyUuid, queue.agent.uuid, targets, visible)),
    gateTargets.then((targets) => getManualBlockers(companyUuid, targets, visible)),
    getTaskRequesters(companyUuid, nonReview.filter((task) => !targetByUuid.get(task.uuid)?.assignee), visible),
    reviewUuids.length ? prisma.activity.findMany({
      where: { companyUuid, targetType: "task", targetUuid: { in: reviewUuids }, action: { in: ["submitted", "status_changed"] } },
      orderBy: { createdAt: "desc" },
      select: { targetType: true, targetUuid: true, action: true, value: true, createdAt: true },
    }) : [],
    pendingDesigns,
  ]);
  const submitted = submissionTimes(activity);
  const targets = new Map(tasks.map((task): [string, TargetFacts] => {
    const agent = agentOwners.get(task.uuid);
    const assignee = targetByUuid.get(task.uuid)?.assignee;
    const owner: Actor | null = assignee?.type === "user"
      ? { type: "user", uuid: assignee.uuid, name: assignee.name }
      : assignee && agent ? { type: "agent", uuid: agent, name: assignee.name } : null;
    const flag = flags.get(task.uuid)?.[0];
    return [task.uuid, {
      status: task.status, isPrerequisite: targetByUuid.has(task.uuid), owner, ownerAgentUuid: agent,
      workingAgents: workers.get(task.uuid)?.map((worker) => worker.uuid) ?? [],
      ownerIdeaRun: ideaRuns.has(task.uuid), gates: gates.get(task.uuid) ?? [],
      block: flag && "block" in flag ? flag.block : undefined, requesters: requesters.get(task.uuid) ?? [],
      reviewedSince: (submitted.get(`task:${task.uuid}`) ?? task.updatedAt).toISOString(),
      awaitsDesignApproval: pending.has(task.uuid),
    }];
  }));
  return { targets, dependencySince, visible };
}

export async function getBlockersToClear(viewer: AuthContext, queue: AgentQueue, now = new Date(queue.generatedAt)): Promise<BlockerGroup[]> {
  const visible = new Set(await accessibleProjectUuids(viewer));
  // The page is user-only. Keep task and gate permissions in force if another server caller supplies agent auth.
  const source = isAgent(viewer) ? {
    ...queue,
    now: viewer.permissions?.includes("task:read") ? queue.now : [],
    inProgress: viewer.permissions?.includes("task:read") ? queue.inProgress : [],
    nextUp: viewer.permissions?.includes("task:read") ? queue.nextUp : [],
    waiting: queue.waiting.filter((gate) => viewer.permissions?.includes(`${gate.item.type}:read`)),
  } : queue;
  const rows = collectBlockers(source, await loadTargets(viewer.companyUuid, source, visible, now));
  await loadBlockerNotes(viewer.companyUuid, rows, now);
  return groupBlockers(rows, viewer);
}
