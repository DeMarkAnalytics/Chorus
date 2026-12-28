import type { AgentQueue, QueueBlocker, QueueEntry } from "@/services/agent-queue.service";
import type { BlockingTask } from "@/services/dependency-blockers.service";
import type { HumanGate } from "@/services/human-gates.service";
import type { HiddenTaskLink } from "@/lib/task-links";
import { MAX_COLLECTION_JSON_BYTES, serializeBoundedGroups, truncateCodePoints, truncateSummaryText } from "./collection-contract";

const TASK_GROUPS = ["nextUp", "inProgress", "now"] as const;
const MAX_STANDALONE_RECIPIENTS = 32;
const MAX_BLOCKING_TASK_REVIEWERS = 32;
const OVER_BUDGET = Symbol("queue payload over budget");

const shortenName = <T extends { name: string }>(actor: T): T =>
  ({ ...actor, name: truncateCodePoints(actor.name, 64) });

type Reviewers = NonNullable<BlockingTask["reviewers"]>;

function shortenBlockingTask(task: BlockingTask | HiddenTaskLink, cache: WeakMap<Reviewers, Reviewers>) {
  if (!("title" in task)) return task;
  let reviewers = task.reviewers && cache.get(task.reviewers);
  if (task.reviewers && !reviewers) {
    reviewers = task.reviewers.slice(0, MAX_BLOCKING_TASK_REVIEWERS).map(shortenName);
    cache.set(task.reviewers, reviewers);
  }
  const reviewersLeftOut = (task.reviewers?.length ?? 0) - (reviewers?.length ?? 0);
  return {
    ...task,
    title: truncateSummaryText(task.title),
    assignee: task.assignee && shortenName(task.assignee),
    ...(reviewers && { reviewers }),
    ...(reviewersLeftOut > 0 && { reviewersLeftOut }),
  };
}

function shortenGate(gate: HumanGate, maxRecipients = gate.waitingFor.length) {
  const waitingFor = gate.waitingFor.slice(0, maxRecipients).map(shortenName);
  const leftOut = gate.waitingFor.length - waitingFor.length;
  return {
    ...gate,
    item: { ...gate.item, title: truncateSummaryText(gate.item.title) },
    waitingFor,
    ...(leftOut > 0 && { waitingForLeftOut: leftOut }),
  };
}

function shortenBlocker(blocker: QueueBlocker, cache: WeakMap<Reviewers, Reviewers>) {
  switch (blocker.kind) {
    case "dependency":
      return {
        ...blocker,
        task: shortenBlockingTask(blocker.task, cache),
        ...("clearFirst" in blocker && { clearFirst: blocker.clearFirst.map((task) => shortenBlockingTask(task, cache)) }),
      };
    case "manual_block":
      if (!("block" in blocker)) return blocker;
      return {
        ...blocker,
        block: {
          ...blocker.block,
          reason: truncateCodePoints(blocker.block.reason, 64),
          waitingOn: blocker.block.waitingOn && shortenName(blocker.block.waitingOn),
          setBy: blocker.block.setBy && shortenName(blocker.block.setBy),
        },
      };
    default:
      return shortenGate(blocker);
  }
}

type OutputBlocker = ReturnType<typeof shortenBlocker> & { clearFirstLeftOut?: number; waitingForLeftOut?: number };
type OutputEntry<T extends QueueEntry> = Omit<T, "blockers"> & { blockers: OutputBlocker[]; blockersLeftOut?: number };

function shortenEntry<T extends QueueEntry>(entry: T, cache: WeakMap<Reviewers, Reviewers>): OutputEntry<T> {
  return {
    ...entry,
    title: entry.title && truncateSummaryText(entry.title),
    projectName: entry.projectName && truncateSummaryText(entry.projectName),
    ideaTitle: entry.ideaTitle && truncateSummaryText(entry.ideaTitle),
    blockers: entry.blockers.map((blocker) => shortenBlocker(blocker, cache)),
  };
}

function trimReviewers(task: ReturnType<typeof shortenBlockingTask>, limit: number) {
  if (!("title" in task) || !task.reviewers || task.reviewers.length <= limit) return task;
  return {
    ...task,
    reviewers: task.reviewers.slice(0, limit),
    reviewersLeftOut: (task.reviewersLeftOut ?? 0) + task.reviewers.length - limit,
  };
}

function trimEntry<T extends OutputEntry<QueueEntry>>(entry: T, limit: number): T {
  const blockers = entry.blockers.slice(0, limit).map((blocker) => {
    if (blocker.kind === "dependency") {
      const task = trimReviewers(blocker.task, limit);
      if (!("clearFirst" in blocker) || !blocker.clearFirst) return { ...blocker, task };
      const clearFirst = blocker.clearFirst.slice(0, limit).map((item) => trimReviewers(item, limit));
      const clearFirstLeftOut = blocker.clearFirst.length - clearFirst.length;
      return { ...blocker, task, clearFirst, ...(clearFirstLeftOut > 0 && { clearFirstLeftOut }) };
    }
    if ("waitingFor" in blocker && blocker.waitingFor.length > limit) {
      return { ...blocker, waitingFor: blocker.waitingFor.slice(0, limit), waitingForLeftOut: blocker.waitingFor.length - limit };
    }
    return blocker;
  });
  const leftOut = entry.blockers.length - blockers.length;
  return { ...entry, blockers, ...(leftOut > 0 && { blockersLeftOut: leftOut }) };
}

/** Stop once even the unescaped contents exceed the budget. Check exact JSON bytes for payloads that might fit. */
function serializeIfFits(value: object): string | null {
  let minimumBytes = 0;
  try {
    const text = JSON.stringify(value, function (key, item: unknown) {
      if (item === undefined) return item;
      if (!Array.isArray(this)) minimumBytes += Buffer.byteLength(key);
      minimumBytes += typeof item === "string" ? Buffer.byteLength(item) : 1;
      if (minimumBytes > MAX_COLLECTION_JSON_BYTES) throw OVER_BUDGET;
      return item;
    }, 2);
    return Buffer.byteLength(text) <= MAX_COLLECTION_JSON_BYTES ? text : null;
  } catch (error) {
    if (error === OVER_BUDGET) return null;
    throw error;
  }
}

export function serializeAgentQueue(queue: AgentQueue): string {
  // The same reviewers can appear under many direct and nested dependencies.
  const cache = new WeakMap<Reviewers, Reviewers>();
  const full = {
    ...queue,
    agent: shortenName(queue.agent),
    // One wait with many eligible recipients must not crowd every later wait out of the response.
    waiting: queue.waiting.map((gate) => shortenGate(gate, MAX_STANDALONE_RECIPIENTS)),
    now: queue.now.map((entry) => shortenEntry(entry, cache)),
    inProgress: queue.inProgress.map((entry) => ({ ...shortenEntry(entry, cache), workedOnBy: entry.workedOnBy.map(shortenName) })),
    nextUp: queue.nextUp.map((entry) => shortenEntry(entry, cache)),
  };

  const withoutWaits = { ...full, waiting: [] };
  if (serializeIfFits(withoutWaits) !== null) return serializeBoundedGroups(full, ["waiting"]);

  // Standalone waits have already yielded. Keep shrinking task detail before dropping any task.
  let trimmed = withoutWaits;
  for (const limit of [16, 8, 4, 2, 1]) {
    trimmed = {
      ...withoutWaits,
      nextUp: full.nextUp.map((entry) => trimEntry(entry, limit)),
      inProgress: full.inProgress.map((entry) => trimEntry(entry, limit)),
      now: full.now.map((entry) => trimEntry(entry, limit)),
    };
    const text = serializeIfFits(trimmed);
    if (text !== null) return text;
  }
  return serializeBoundedGroups(trimmed, TASK_GROUPS);
}
