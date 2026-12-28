import type { AgentQueue, QueueBlocker, QueueEntry } from "@/services/agent-queue.service";
import type { BlockingTask } from "@/services/dependency-blockers.service";
import type { HumanGate } from "@/services/human-gates.service";
import type { HiddenTaskLink } from "@/lib/task-links";
import { MAX_COLLECTION_JSON_BYTES, serializeBoundedGroups, truncateCodePoints, truncateSummaryText } from "./collection-contract";

const TASK_GROUPS = ["nextUp", "inProgress", "now"] as const;
const MAX_STANDALONE_RECIPIENTS = 32;

const shortenName = <T extends { name: string }>(actor: T): T =>
  ({ ...actor, name: truncateCodePoints(actor.name, 64) });

function shortenBlockingTask(task: BlockingTask | HiddenTaskLink) {
  return "title" in task
    ? {
      ...task,
      title: truncateSummaryText(task.title),
      assignee: task.assignee && shortenName(task.assignee),
      ...(task.reviewers && { reviewers: task.reviewers.map(shortenName) }),
    }
    : task;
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

function shortenBlocker(blocker: QueueBlocker) {
  switch (blocker.kind) {
    case "dependency":
      return {
        ...blocker,
        task: shortenBlockingTask(blocker.task),
        ...("clearFirst" in blocker && { clearFirst: blocker.clearFirst.map(shortenBlockingTask) }),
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

function shortenEntry<T extends QueueEntry>(entry: T): OutputEntry<T> {
  return {
    ...entry,
    title: entry.title && truncateSummaryText(entry.title),
    projectName: entry.projectName && truncateSummaryText(entry.projectName),
    ideaTitle: entry.ideaTitle && truncateSummaryText(entry.ideaTitle),
    blockers: entry.blockers.map(shortenBlocker),
  };
}

function trimReviewers(task: ReturnType<typeof shortenBlockingTask>, limit: number) {
  if (!("title" in task) || !task.reviewers || task.reviewers.length <= limit) return task;
  return { ...task, reviewers: task.reviewers.slice(0, limit), reviewersLeftOut: task.reviewers.length - limit };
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

export function serializeAgentQueue(queue: AgentQueue): string {
  const full = {
    ...queue,
    agent: shortenName(queue.agent),
    // One wait with many eligible recipients must not crowd every later wait out of the response.
    waiting: queue.waiting.map((gate) => shortenGate(gate, MAX_STANDALONE_RECIPIENTS)),
    now: queue.now.map(shortenEntry),
    inProgress: queue.inProgress.map((entry) => ({ ...shortenEntry(entry), workedOnBy: entry.workedOnBy.map(shortenName) })),
    nextUp: queue.nextUp.map(shortenEntry),
  };

  const withoutWaits = { ...full, waiting: [] };
  const fits = (payload: typeof full): boolean =>
    Buffer.byteLength(JSON.stringify(payload, null, 2)) <= MAX_COLLECTION_JSON_BYTES;
  if (fits(withoutWaits)) return serializeBoundedGroups(full, ["waiting"]);

  // Standalone waits have already yielded. Keep shrinking task detail before dropping any task.
  let trimmed = withoutWaits;
  for (const limit of [16, 8, 4, 2, 1]) {
    trimmed = {
      ...withoutWaits,
      nextUp: full.nextUp.map((entry) => trimEntry(entry, limit)),
      inProgress: full.inProgress.map((entry) => trimEntry(entry, limit)),
      now: full.now.map((entry) => trimEntry(entry, limit)),
    };
    if (fits(trimmed)) return JSON.stringify(trimmed, null, 2);
  }
  return serializeBoundedGroups(trimmed, TASK_GROUPS);
}
