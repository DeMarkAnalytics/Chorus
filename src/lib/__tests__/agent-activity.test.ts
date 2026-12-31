import { describe, it, expect } from "vitest";
import {
  resolveActivity,
  isReportFresh,
  REPORTED_ACTIVITY_TTL_MS,
  type AgentLifecycleSignals,
} from "@/lib/agent-activity";

const now = new Date("2026-12-08T12:00:00Z");
const task = { type: "task" as const, uuid: "task-1", title: "Build it" };
const idea = { type: "idea" as const, uuid: "idea-1", title: "An idea" };
const proposal = { type: "proposal" as const, uuid: "prop-1" };

function ago(ms: number) {
  return new Date(now.getTime() - ms);
}

describe("resolveActivity — lifecycle derivation", () => {
  it("is idle when nothing is assigned", () => {
    expect(resolveActivity({ lifecycle: {}, now })).toEqual({ activity: "idle", source: "lifecycle" });
  });

  it("is working with an in-progress task", () => {
    expect(resolveActivity({ lifecycle: { workingTasks: [task] }, now })).toEqual({
      activity: "working",
      source: "lifecycle",
      entity: task,
    });
  });

  it("is researching during a research turn", () => {
    const r = resolveActivity({ lifecycle: { researching: [idea] }, now });
    expect(r).toMatchObject({ activity: "researching", source: "lifecycle", entity: idea });
  });

  it("is planning while elaborating an idea or drafting a proposal", () => {
    expect(resolveActivity({ lifecycle: { planning: [idea] }, now }).activity).toBe("planning");
    expect(resolveActivity({ lifecycle: { planning: [proposal] }, now })).toMatchObject({
      activity: "planning",
      entity: proposal,
    });
  });

  it("ranks working over researching over planning", () => {
    const all: AgentLifecycleSignals = { workingTasks: [task], researching: [idea], planning: [proposal] };
    expect(resolveActivity({ lifecycle: all, now }).activity).toBe("working");
    expect(resolveActivity({ lifecycle: { researching: [idea], planning: [proposal] }, now }).activity).toBe(
      "researching",
    );
  });
});

describe("resolveActivity — waiting", () => {
  it("is waiting on a human when a working task is blocked on one", () => {
    const wait = { on: "human" as const, kind: "review", entity: task };
    const r = resolveActivity({ lifecycle: { workingTasks: [task], waitingOnHuman: [wait] }, now });
    expect(r).toEqual({ activity: "waiting", source: "lifecycle", wait, entity: task });
  });

  it("is waiting on a machine when a working task is blocked on one", () => {
    const wait = { on: "machine" as const, kind: "ci" };
    const r = resolveActivity({ lifecycle: { workingTasks: [task], waitingOnMachine: [wait] }, now });
    expect(r).toMatchObject({ activity: "waiting", wait: { on: "machine", kind: "ci" }, entity: task });
  });

  it("prefers the human wait when both are present", () => {
    const r = resolveActivity({
      lifecycle: {
        workingTasks: [task],
        waitingOnMachine: [{ on: "machine", kind: "ci" }],
        waitingOnHuman: [{ on: "human", kind: "comment" }],
      },
      now,
    });
    expect(r.wait?.on).toBe("human");
  });

  it("keeps working while another task is unblocked", () => {
    const other = { type: "task" as const, uuid: "task-2" };
    const r = resolveActivity({
      lifecycle: { workingTasks: [task, other], waitingOnHuman: [{ on: "human", kind: "review", entity: task }] },
      now,
    });
    expect(r).toEqual({ activity: "working", source: "lifecycle", entity: other });
  });

  it("waits when every working task is blocked, preferring a human blocker", () => {
    const other = { type: "task" as const, uuid: "task-2" };
    const r = resolveActivity({
      lifecycle: {
        workingTasks: [task, other],
        waitingOnMachine: [{ on: "machine", kind: "ci", entity: task }],
        waitingOnHuman: [{ on: "human", kind: "review", entity: other }],
      },
      now,
    });
    expect(r).toMatchObject({ activity: "waiting", wait: { on: "human" }, entity: other });
  });

  it("ignores a blocker on a task the agent is not working", () => {
    const r = resolveActivity({
      lifecycle: { workingTasks: [task], waitingOnHuman: [{ on: "human", entity: { type: "task", uuid: "x" } }] },
      now,
    });
    expect(r.activity).toBe("working");
  });

  it("does not wait without a working task", () => {
    const r = resolveActivity({ lifecycle: { waitingOnMachine: [{ on: "machine" }] }, now });
    expect(r.activity).toBe("idle");
  });
});

describe("resolveActivity — live work precedence", () => {
  it("keeps live project work ahead of planning, after assigned tasks and research", () => {
    const activeWork = { type: "task", uuid: "review-target" } as const;
    const research = { type: "idea", uuid: "research-target" } as const;
    const lifecycle = { activeWork: [activeWork], planning: [idea] };
    expect(resolveActivity({ lifecycle, now })).toMatchObject({ activity: "working", entity: activeWork });
    expect(resolveActivity({ lifecycle: { ...lifecycle, researching: [research] }, now }))
      .toMatchObject({ activity: "researching", entity: research });
    expect(resolveActivity({ lifecycle: { ...lifecycle, researching: [research], workingTasks: [task] }, now }))
      .toMatchObject({ activity: "working", entity: task });
  });
});

describe("resolveActivity — reported override", () => {
  it("overrides the lifecycle with a fresh report", () => {
    const r = resolveActivity({
      lifecycle: { workingTasks: [task] },
      reported: { activity: "researching", reason: "reading docs", reportedAt: ago(60_000) },
      now,
    });
    expect(r).toEqual({ activity: "researching", source: "reported", reason: "reading docs", relatedEntity: task });
  });

  it("keeps a reported working pose linked to its live turn ahead of unrelated research", () => {
    const activeWork = { type: "task", uuid: "review-target" } as const;
    const resolved = resolveActivity({
      lifecycle: { activeWork: [activeWork], researching: [idea] },
      reported: { activity: "working", reportedAt: now },
      now,
    });
    expect(resolved).toEqual({ activity: "working", source: "reported", entity: activeWork });
  });

  it("links the matching lifecycle entity to a reported activity", () => {
    const r = resolveActivity({
      lifecycle: { workingTasks: [task] },
      reported: { activity: "working", reportedAt: ago(1000) },
      now,
    });
    expect(r).toEqual({ activity: "working", source: "reported", entity: task });
  });

  it("reports waiting on a human or a machine", () => {
    const human = resolveActivity({
      lifecycle: { workingTasks: [task] },
      reported: { activity: "waiting", waitingOn: "human", reason: "approval", reportedAt: ago(1000) },
      now,
    });
    expect(human).toMatchObject({ wait: { on: "human" }, reason: "approval" });
    const machine = resolveActivity({
      lifecycle: {},
      reported: { activity: "waiting", reportedAt: ago(1000) },
      now,
    });
    expect(machine.wait).toEqual({ on: "machine" });
  });

  it("can report idle while work is assigned", () => {
    const r = resolveActivity({
      lifecycle: { workingTasks: [task] },
      reported: { activity: "idle", reportedAt: now },
      now,
    });
    expect(r).toEqual({ activity: "idle", source: "reported" });
  });

  it("falls back to the lifecycle once the report expires", () => {
    const r = resolveActivity({
      lifecycle: { planning: [idea] },
      reported: { activity: "working", reportedAt: ago(REPORTED_ACTIVITY_TTL_MS) },
      now,
    });
    expect(r).toMatchObject({ activity: "planning", source: "lifecycle" });
  });

  it("honours a custom TTL", () => {
    const reported = { activity: "working" as const, reportedAt: ago(5_000) };
    expect(resolveActivity({ lifecycle: {}, reported, now, ttlMs: 10_000 }).source).toBe("reported");
    expect(resolveActivity({ lifecycle: {}, reported, now, ttlMs: 1_000 }).source).toBe("lifecycle");
  });

  it("ignores an unknown or malformed report", () => {
    expect(
      resolveActivity({
        lifecycle: {},
        reported: { activity: "napping" as never, reportedAt: now },
        now,
      }).source,
    ).toBe("lifecycle");
    expect(
      resolveActivity({ lifecycle: {}, reported: { activity: "working", reportedAt: "not a date" }, now }).source,
    ).toBe("lifecycle");
    expect(resolveActivity({ lifecycle: {}, reported: null, now }).activity).toBe("idle");
  });
});

describe("isReportFresh", () => {
  it("accepts ISO strings and small future skew", () => {
    expect(isReportFresh({ activity: "working", reportedAt: ago(1000).toISOString() }, now)).toBe(true);
    expect(isReportFresh({ activity: "working", reportedAt: new Date(now.getTime() + 5000) }, now)).toBe(true);
  });

  it("accepts a report exactly at the skew limit", () => {
    expect(isReportFresh({ activity: "working", reportedAt: new Date(now.getTime() + 60_000) }, now)).toBe(true);
    expect(isReportFresh({ activity: "working", reportedAt: new Date(now.getTime() + 60_001) }, now)).toBe(false);
  });

  it("rejects a report stamped far in the future", () => {
    expect(isReportFresh({ activity: "working", reportedAt: new Date(now.getTime() + 60 * 60 * 1000) }, now)).toBe(
      false,
    );
  });
});

describe("resolveActivity: token limit", () => {
  const resetsAt = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  const observedAt = ago(60 * 60 * 1000);
  const out = { state: "out" as const, resetsAt, observedAt };
  const near = { state: "near" as const, resetsAt, observedAt };
  const shown = (state: "out" | "near") => ({ state, resetsAt: resetsAt.toISOString() });
  const runBefore = ago(2 * 60 * 60 * 1000);
  const runAfter = ago(60 * 1000);
  const review = { on: "human" as const, kind: "review", entity: task };
  const ci = { on: "machine" as const, kind: "ci", entity: task };
  const places: Array<[string, AgentLifecycleSignals, typeof task | typeof idea | typeof proposal]> = [
    ["working", { workingTasks: [task] }, task],
    ["working on live project work", { activeWork: [task] }, task],
    ["researching", { researching: [idea] }, idea],
    ["planning", { planning: [proposal] }, proposal],
    ["waiting on a machine", { workingTasks: [task], waitingOnMachine: [ci] }, task],
  ];

  it("changes nothing without a limit", () => {
    for (const [, lifecycle] of places) {
      const plain = resolveActivity({ lifecycle, now });
      expect(resolveActivity({ lifecycle, now, limit: null })).toEqual(plain);
      expect(resolveActivity({ lifecycle, now, limit: undefined, liveRunStartedAt: runAfter })).toEqual(plain);
    }
  });

  it.each(places)("sends an agent that is %s to the arcade when it is out of tokens, and keeps its work", (_, lifecycle, kept) => {
    const arcade = { activity: "idle", source: "lifecycle", limit: shown("out"), relatedEntity: kept };
    expect(resolveActivity({ lifecycle, now, limit: out })).toEqual(arcade);
    // A run that began before the limit was reported is the run that used it up.
    expect(resolveActivity({ lifecycle, now, limit: out, liveRunStartedAt: runBefore })).toEqual(arcade);
    expect(resolveActivity({ lifecycle, now, limit: out, liveRunStartedAt: observedAt })).toEqual(arcade);
  });

  it.each(places)("leaves an agent that is %s in its place when a run started after the limit was reported", (_, lifecycle) => {
    const plain = resolveActivity({ lifecycle, now });
    expect(resolveActivity({ lifecycle, now, limit: out, liveRunStartedAt: runAfter })).toEqual(plain);
    expect(plain).not.toHaveProperty("limit");
  });

  it.each(places)("sends an agent that is %s to the arcade when it is near its limit and has no run", (_, lifecycle, kept) => {
    expect(resolveActivity({ lifecycle, now, limit: near })).toEqual({
      activity: "idle", source: "lifecycle", limit: shown("near"), relatedEntity: kept,
    });
    expect(resolveActivity({ lifecycle, now, limit: near, liveRunStartedAt: null })).toMatchObject({ activity: "idle" });
  });

  it.each(places)("leaves an agent that is %s in its place, with today's details, while it runs near its limit", (_, lifecycle) => {
    const plain = resolveActivity({ lifecycle, now });
    for (const liveRunStartedAt of [runBefore, runAfter]) {
      expect(resolveActivity({ lifecycle, now, limit: near, liveRunStartedAt })).toEqual(plain);
    }
    expect(plain).not.toHaveProperty("limit");
  });

  it("keeps an agent that waits on a person in the waiting area, in both states and with or without a run", () => {
    const lifecycle = { workingTasks: [task], waitingOnHuman: [review] };
    const waiting = { activity: "waiting", source: "lifecycle", wait: review, entity: task };
    for (const limit of [out, near]) {
      for (const liveRunStartedAt of [undefined, runBefore, runAfter]) {
        expect(resolveActivity({ lifecycle, now, limit, liveRunStartedAt })).toEqual(waiting);
      }
    }
    // Reported by the agent itself, with its own text.
    const reported = { activity: "waiting" as const, waitingOn: "human" as const, reason: "Needs a decision", reportedAt: ago(60_000) };
    expect(resolveActivity({ lifecycle: { workingTasks: [task] }, reported, now, limit: out })).toEqual({
      activity: "waiting", source: "reported", wait: { on: "human" }, reason: "Needs a decision", entity: task,
    });
  });

  it("sends an agent that reports a wait on a machine to the arcade", () => {
    const reported = { activity: "waiting" as const, waitingOn: "machine" as const, reason: "rate limit", reportedAt: ago(60_000) };
    expect(resolveActivity({ lifecycle: { workingTasks: [task] }, reported, now, limit: out })).toEqual({
      activity: "idle", source: "lifecycle", limit: shown("out"), relatedEntity: task,
    });
  });

  it("shows the wait for review that a fresh working report hides, when the agent has no run", () => {
    const lifecycle = { workingTasks: [task], waitingOnHuman: [review] };
    const reported = { activity: "working" as const, reason: "Finishing up", reportedAt: ago(60_000) };
    const waiting = { activity: "waiting", source: "lifecycle", wait: review, entity: task };
    expect(resolveActivity({ lifecycle, reported, now }).activity).toBe("working");
    expect(resolveActivity({ lifecycle, reported, now, limit: near })).toEqual(waiting);
    expect(resolveActivity({ lifecycle, reported, now, limit: out })).toEqual(waiting);
    expect(resolveActivity({ lifecycle, reported, now, limit: out, liveRunStartedAt: runBefore })).toEqual(waiting);
  });

  it("leaves that agent in its place while a run keeps it there: the run goes before the hidden wait", () => {
    const lifecycle = { workingTasks: [task], waitingOnHuman: [review] };
    const reported = { activity: "working" as const, reason: "Finishing up", reportedAt: ago(60_000) };
    const working = resolveActivity({ lifecycle, reported, now });
    expect(working).toMatchObject({ activity: "working", source: "reported", reason: "Finishing up" });
    expect(resolveActivity({ lifecycle, reported, now, limit: near, liveRunStartedAt: runBefore })).toEqual(working);
    expect(resolveActivity({ lifecycle, reported, now, limit: out, liveRunStartedAt: runAfter })).toEqual(working);
    expect(working).not.toHaveProperty("limit");
  });

  it("keeps the work link when a fresh idle report has none", () => {
    const reported = { activity: "idle" as const, reportedAt: ago(60_000) };
    expect(resolveActivity({ lifecycle: { workingTasks: [task] }, reported, now })).toEqual({ activity: "idle", source: "reported" });
    expect(resolveActivity({ lifecycle: { workingTasks: [task] }, reported, now, limit: out })).toEqual({
      activity: "idle", source: "lifecycle", limit: shown("out"), relatedEntity: task,
    });
  });

  it("links the work that the result names, before the work the lifecycle alone would name", () => {
    const activeWork = { type: "task", uuid: "review-target" } as const;
    const lifecycle = { activeWork: [activeWork], researching: [idea] };
    const reported = { activity: "working" as const, reportedAt: ago(60_000) };
    // The fresh report is linked to the live work. Without it, the lifecycle names the idea.
    expect(resolveActivity({ lifecycle, reported, now })).toMatchObject({ entity: activeWork });
    expect(resolveActivity({ lifecycle, now })).toMatchObject({ entity: idea });
    expect(resolveActivity({ lifecycle, reported, now, limit: out })).toEqual({
      activity: "idle", source: "lifecycle", limit: shown("out"), relatedEntity: activeWork,
    });
    expect(resolveActivity({ lifecycle, now, limit: out })).toMatchObject({ relatedEntity: idea });
  });

  it("keeps the related work of a fresh report, and drops its text and its source", () => {
    // Reports research while it holds a task: the task is the report's related work.
    const reported = { activity: "researching" as const, reason: "Reading the docs", reportedAt: ago(60_000) };
    expect(resolveActivity({ lifecycle: { workingTasks: [task] }, reported, now })).toMatchObject({ relatedEntity: task, reason: "Reading the docs" });
    const arcade = resolveActivity({ lifecycle: { workingTasks: [task] }, reported, now, limit: near });
    expect(arcade).toEqual({ activity: "idle", source: "lifecycle", limit: shown("near"), relatedEntity: task });
    for (const key of ["entity", "wait", "reason"]) expect(arcade).not.toHaveProperty(key);
  });

  it("shows the state and the time for an idle agent, without a work link", () => {
    for (const state of ["out", "near"] as const) {
      const arcade = resolveActivity({ lifecycle: {}, now, limit: { state, resetsAt, observedAt } });
      expect(arcade).toEqual({ activity: "idle", source: "lifecycle", limit: shown(state) });
      expect(arcade).not.toHaveProperty("relatedEntity");
    }
  });

  it("passes on the state and the reset time only", () => {
    const limit = { ...out, usedPercent: 100, credentialKey: "Ember:daemon", status: "rejected" };
    const arcade = resolveActivity({ lifecycle: { workingTasks: [task] }, now, limit });
    expect(arcade.limit).toEqual({ state: "out", resetsAt: resetsAt.toISOString() });
    expect(JSON.stringify(arcade)).not.toMatch(/usedPercent|credentialKey|rejected|observedAt/);
  });
});
