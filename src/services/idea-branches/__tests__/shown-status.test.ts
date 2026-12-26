import { describe, expect, it } from "vitest";
import { isFinished, shownStatus, type StatusRow } from "../shown-status";

const EARLY = new Date("2026-12-25T10:00:00Z");
const LATE = new Date("2026-12-25T11:00:00Z");
const by = { type: "agent", uuid: "a1" };

const row = (over: Partial<StatusRow> = {}): StatusRow => ({
  prNumber: 7, reportedStatus: null, reportedByType: null, reportedByUuid: null, reportedAt: null,
  hostStatus: null, hostReadAt: null, hostError: null, ...over,
});
const report = (status: string, at = EARLY) => ({ reportedStatus: status, reportedByType: by.type, reportedByUuid: by.uuid, reportedAt: at });
const host = (status: string, at = EARLY) => ({ hostStatus: status, hostReadAt: at });
const fromHost = (status: string, at = EARLY, problem: string | null = null) => ({ status, source: "host", at: at.toISOString(), by: null, problem });
const fromReport = (status: string, at = EARLY, problem: string | null = null) => ({ status, source: "report", at: at.toISOString(), by, problem });

describe("shownStatus", () => {
  it.each([
    ["connected", { connected: true }, {}],
    ["not connected", { connected: false }, {}],
    ["the last check failed", { connected: true }, { hostError: "auth" }],
  ])("rule 1: a merge read from the host can't be replaced by a newer report (%s)", (_, connection, over) => {
    expect(shownStatus(row({ ...host("merged"), ...report("open", LATE), ...over }), connection)).toEqual(fromHost("merged"));
  });

  it("rule 2: without a connection it shows the report, or else the last host status", () => {
    const off = { connected: false };
    expect(shownStatus(row({ ...host("open", LATE), ...report("approved") }), off)).toEqual(fromReport("approved", EARLY, "not_connected"));
    expect(shownStatus(row(host("open")), off)).toEqual(fromHost("open", EARLY, "not_connected"));
    // The error of an earlier connection does not matter any more.
    expect(shownStatus(row({ ...report("open"), hostError: "auth" }), off)).toEqual(fromReport("open", EARLY, "not_connected"));
  });

  it("rule 3: after a successful check it shows the host status, also when a report is newer", () => {
    expect(shownStatus(row({ ...host("open"), ...report("merged", LATE) }), { connected: true })).toEqual(fromHost("open"));
  });

  it("rule 4: after a failed check it shows the newer of the two, with the problem", () => {
    const failed = (over: Partial<StatusRow>) => shownStatus(row({ hostError: "rate_limited", ...over }), { connected: true });
    expect(failed({ ...host("open"), ...report("merged", LATE) })).toEqual(fromReport("merged", LATE, "rate_limited"));
    expect(failed({ ...host("approved", LATE), ...report("open") })).toEqual(fromHost("approved", LATE, "rate_limited"));
    expect(failed(host("open"))).toEqual(fromHost("open", EARLY, "rate_limited"));
    expect(failed(report("open"))).toEqual(fromReport("open", EARLY, "rate_limited"));
  });

  it("rule 5: before the first check it shows the report without a problem", () => {
    expect(shownStatus(row(report("draft")), { connected: true })).toEqual(fromReport("draft"));
  });

  it("rule 6: without any status it shows none", () => {
    const none = { status: null, source: null, at: null, by: null };
    expect(shownStatus(row(), { connected: true })).toEqual({ ...none, problem: null });
    expect(shownStatus(row(), { connected: false })).toEqual({ ...none, problem: "not_connected" });
    expect(shownStatus(row({ hostError: "no_access" }), { connected: true })).toEqual({ ...none, problem: "no_access" });
  });

  it("a branch without a pull request has no status and no problem", () => {
    expect(shownStatus(row({ prNumber: null }), { connected: false })).toEqual({ status: null, source: null, at: null, by: null, problem: null });
  });
});

it("only merged and closed are finished", () => {
  const finished = (["draft", "open", "approved", "merged", "closed", null] as const).filter((status) => isFinished({ status }));
  expect(finished).toEqual(["merged", "closed"]);
});
