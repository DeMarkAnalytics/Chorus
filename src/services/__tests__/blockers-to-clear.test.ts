import { describe, expect, it } from "vitest";
import type { AgentQueue, NextUpEntry } from "../agent-queue.service";
import { blockerAgentNote } from "../blocker-agent-notes.service";
import { collectBlockers, groupBlockers } from "../blockers-to-clear.service";
import type { BlockingTask, DependencyBlocker } from "../dependency-blockers.service";
import type { HumanGate } from "../human-gates.service";
import type { PlanLimitSampleRow } from "../plan-limit.service";

const now = new Date("2026-12-28T10:00:00Z");
const since = now.toISOString();
const before = new Date(now.getTime() - 3600_000).toISOString();
const you = { type: "user", uuid: "you", name: "Avery" } as const;
const other = { type: "user", uuid: "other", name: "Dara" } as const;
const agent = { type: "agent", uuid: "agent", name: "Atlas" } as const;
const worker = { type: "agent", uuid: "worker", name: "Vega" } as const;

type Facts = Parameters<typeof collectBlockers>[1]["targets"] extends ReadonlyMap<string, infer F> ? F : never;
type Options = { direct?: BlockingTask; clearFirst?: (BlockingTask | { hidden: true })[]; waiting?: HumanGate[] };

function target(uuid: string, state: BlockingTask["state"] = "ready"): BlockingTask {
  return { uuid, state, title: uuid, projectUuid: "visible", assignee: worker };
}

function facts(overrides: Partial<Facts> = {}): Facts {
  return { status: "assigned", isPrerequisite: true, owner: worker, ownerAgentUuid: worker.uuid, requesters: [], workingAgents: [], ownerIdeaRun: false,
    gates: [], reviewedSince: before, awaitsDesignApproval: false, ...overrides };
}

function gate(kind: HumanGate["kind"], uuid: string, waitingFor: HumanGate["waitingFor"] = [you], itemUuid = "direct"): HumanGate {
  return { uuid, kind, since, waitingFor, item: { type: "task", uuid: itemUuid, projectUuid: "visible", title: itemUuid },
    holdsStart: false, questionCount: kind === "questions" ? 2 : null };
}

const flag = { since, reason: "Vendor reply", until: null, pullRequest: null, setBy: other, waitingOn: null };

function entry(uuid: string, blockers: NextUpEntry["blockers"], priority = "medium"): NextUpEntry {
  return { taskUuid: uuid, title: uuid, projectUuid: "visible", projectName: "Project", ideaUuid: null, ideaTitle: null,
    assignedAt: since, status: "assigned", priority, pinnedTo: null, queued: false, ready: false, blockers };
}

function queue(nextUp: NextUpEntry[], waiting: HumanGate[] = []): AgentQueue {
  return { nextUp, waiting, now: [], inProgress: [], agent, generatedAt: since, leftOut: 0, waitingLeftOut: 0,
    totals: { now: 0, inProgress: 0, nextUp: nextUp.length, waiting: waiting.length } };
}

function read(lookup: Record<string, Facts>, { direct = target("direct"), clearFirst = [], waiting = [] }: Options = {}) {
  const dependency: DependencyBlocker = { kind: "dependency", task: direct, clearFirst };
  return collectBlockers(queue([entry("held", [dependency])], waiting), {
    targets: new Map(Object.entries(lookup)), dependencySince: new Map([[`held:${direct.uuid}`, since]]), visible: new Set(["visible"]),
  });
}

describe("collectBlockers", () => {
  it.each([facts({ workingAgents: [worker.uuid] }), facts({ ownerIdeaRun: true })])("omits active work ahead of gates and flags", (active) => {
    expect(read({ direct: { ...active, block: flag, gates: [gate("questions", "ask")] } })).toEqual([]);
  });

  it("shows only verification and treats check-ins by the submitter differently from other workers", () => {
    const reviewing = { ...target("direct", "waits_for_review"), reviewers: [you] };
    const pending = facts({ status: "to_verify", workingAgents: [worker.uuid], block: flag, gates: [gate("questions", "ask")] });
    const waiting = [gate("verification", "direct"), gate("questions", "standalone question")];
    expect(read({ direct: pending }, { direct: reviewing, waiting })).toEqual([
      expect.objectContaining({ key: "verification:direct", since: before, holdsUp: [expect.objectContaining({ uuid: "held" })] }),
    ]);
    expect(read({ direct: { ...pending, workingAgents: [agent.uuid] } }, { direct: reviewing, waiting })).toEqual([]);
  });

  it("retains standalone waits on a submitted task when no queued task depends on it", () => {
    const waiting = [gate("verification", "direct"), gate("questions", "standalone question")];
    const rows = collectBlockers(queue([], waiting), {
      targets: new Map([["direct", facts({ status: "to_verify", isPrerequisite: false })]]),
      visible: new Set(["visible"]), dependencySince: new Map(),
    });
    expect(rows).toMatchObject([
      { kind: "verification", holdsUp: [] },
      { kind: "questions", holdsUp: [] },
    ]);
  });

  it("replaces a task row with separate questions, approval requests, and a manual flag", () => {
    const gates = [gate("questions", "ask"), gate("approval_request", "yes-no"), gate("approval_request", "color")];
    const blockedOwnTask = facts({ owner: agent, gates, block: flag });
    expect(read({ direct: blockedOwnTask }).map(({ key }) => key)).toEqual([
      "questions:ask", "approval_request:yes-no", "approval_request:color", "manual_block:direct",
    ]);
    expect(read({ direct: facts({ owner: agent }) })).toEqual([]);
  });

  it("names the pull request that a flagged task waits for, and leaves it in the group of who it waits for", () => {
    const pullRequest = { url: "https://forge.test/acme/web/pull/1", name: "acme/web#1", host: "Forge", status: "open" as const, problem: null };
    const held = [entry("one", [{ kind: "manual_block", block: { ...flag, pullRequest } }]), entry("two", [{ kind: "manual_block", block: { ...flag, waitingOn: other, pullRequest } }])];
    const rows = collectBlockers(queue(held), { targets: new Map(), visible: new Set(["visible"]), dependencySince: new Map() });
    expect(rows.map((row) => row.pullRequest)).toEqual([pullRequest, pullRequest]);
    expect(rows.map(({ outsideChorus, actors }) => [!!outsideChorus, actors.map(({ name }) => name)])).toEqual([[true, []], [false, ["Dara"]]]);
  });

  it("follows both branches, includes a gate on the first task, and ignores hidden ends", () => {
    const options = { direct: target("direct", "waiting"), clearFirst: [target("first"), { hidden: true } as const, target("second")] };
    const lookup = { direct: facts({ gates: [gate("questions", "ask")], block: flag }), first: facts(), second: facts() };
    expect(read(lookup, options).map(({ key }) => key)).toEqual(["questions:ask", "manual_block:direct", "task:first", "task:second"]);
    expect(read({ direct: facts() }, { ...options, clearFirst: [{ hidden: true }] })).toEqual([]);
    expect(read({ direct: facts({ status: "in_progress" }) }, { ...options, clearFirst: [] })).toMatchObject([{ key: "task:direct", taskState: "ready" }]);
  });

  it("shows a paused prerequisite, and groups an unassigned prerequisite with its idea requesters", () => {
    expect(read({ direct: facts({ status: "in_progress" }) })).toMatchObject([{ taskState: "in_progress" }]);
    expect(read({ direct: facts({ owner: null, requesters: [other] }) })).toMatchObject([
      { unassigned: true, actors: [{ ...other, note: null }] },
    ]);
  });

  it.each([true, false])("routes a question consistently across both sources (prerequisite listed first: %s)", (first) => {
    const queuedGate = gate("questions", "ask", [you]);
    const prereqGate = gate("questions", "ask", [other]);
    const direct = entry("direct", [queuedGate]);
    const dependent = entry("held", [{ kind: "dependency", task: target("direct"), clearFirst: [] }]);
    const rows = collectBlockers(queue(first ? [direct, dependent] : [dependent, direct]), {
      targets: new Map([["direct", facts({ gates: [prereqGate] })]]), visible: new Set(["visible"]),
      dependencySince: new Map([["held:direct", since]]),
    });
    expect(rows).toEqual([expect.objectContaining({
      key: "questions:ask", actors: [{ ...other, note: null }], holdsUp: expect.arrayContaining([
        expect.objectContaining({ uuid: "direct" }), expect.objectContaining({ uuid: "held" }),
      ]),
    })]);
  });

  it("deduplicates rows and held tasks, uses earliest wait and highest priority, and orders every group", () => {
    const dependency: DependencyBlocker = { kind: "dependency", task: target("direct"), clearFirst: [] };
    const held = [
      entry("one", [dependency, dependency, { kind: "manual_block", block: flag }], "unknown"),
      entry("two", [dependency, gate("mention", "ping", [you, worker], "two")], "high"),
      entry("three", [dependency], "low"),
    ];
    const waiting = [
      gate("proposal_approval", "approve", [you]), gate("approval_request", "ask", [other, worker]),
      gate("questions", "question", [worker, other]), gate("mention", "solo", [other]),
      gate("questions", "orphan", []),
    ];
    const rows = collectBlockers(queue(held, waiting), {
      targets: new Map([["direct", facts()]]), visible: new Set(["visible"]),
      dependencySince: new Map([["one:direct", since], ["two:direct", before], ["three:direct", since]]),
    });
    const groups = groupBlockers(rows, { type: "user", actorUuid: you.uuid });
    expect(groups.map(({ who }) => who)).toEqual(["you", "people", "people", "agent", "nobody", "outside"]);
    expect(groups[0].blockers.map(({ key }) => key)).toEqual(["mention:ping", "proposal_approval:approve"]);
    expect(groups[0].blockers[1]).toMatchObject({ highestPriority: null, holdsUp: [] });
    expect(groups[1].blockers.map(({ key }) => key)).toEqual(["approval_request:ask", "questions:question"]);
    expect(groups[3].blockers[0]).toMatchObject({ since: before, highestPriority: "high", holdsUp: { length: 3 } });
    expect(groups[4].blockers.map(({ key }) => key)).toEqual(["questions:orphan"]);
    expect(groups[5].blockers[0].highestPriority).toBe("unknown");
  });
});

describe("agent notes", () => {
  const connection = { status: "online", lastSeenAt: now, clientType: "codex" };
  const reset = new Date(now.getTime() + 3600_000);
  const sample: PlanLimitSampleRow = {
    agentUuid: worker.uuid, credentialKey: "example", credentialKind: "codex", source: "codex",
    window: "five_hour", status: "rejected", usedPercent: 100, resetsAt: reset, observedAt: now,
  };
  const note = (connections: typeof connection[], samples = [sample], stop?: Date) =>
    blockerAgentNote(worker.uuid, connections, samples, stop, now);
  it("uses the latest offline timestamp and gives offline precedence over both other notes", () => {
    const offline = { ...connection, status: "offline" };
    expect(note([offline, { ...offline, lastSeenAt: new Date(before) }], [sample], now)).toEqual({ kind: "offline", since });
    expect(note([], [sample], now)).toBeNull();
  });
  it("requires all live clients to be limited, gives limit precedence over stop, and clears a continued stop", () => {
    const second = { ...connection, clientType: "claude_code" };
    expect(note([connection, second])).toBeNull();
    expect(note([connection, second], [sample], now)).toEqual({ kind: "stopped", at: since });
    expect(note([connection], [sample], now)).toEqual({ kind: "limit", until: reset.toISOString() });
    expect(note([connection, second], [sample, { ...sample, credentialKind: "daemon", resetsAt: new Date(reset.getTime() - 60_000) }], now))
      .toEqual({ kind: "limit", until: new Date(reset.getTime() - 60_000).toISOString() });
    expect(note([connection], [])).toBeNull();
  });
});
