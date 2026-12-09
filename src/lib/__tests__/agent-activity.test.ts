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
