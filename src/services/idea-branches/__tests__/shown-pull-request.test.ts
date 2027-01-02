import { describe, expect, it } from "vitest";
import type { BranchView } from "../view.service";
import { awaitedLabel, openRequest, shownPullRequest, type PullRequestLabel, type PullRequestLine } from "../shown-pull-request";

type Facts = NonNullable<BranchView["pullRequest"]>;
type Status = BranchView["status"]["status"];
const HEAD = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d", OLDER = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c";
const URL = "https://github.com/acme/web/pull/7";
const review = (state: string, author: string | null = "mona-lee", submittedAt = "2026-12-31T10:00:00.000Z"): Facts["reviews"][number] =>
  ({ author, state, url: `${URL}#review-${author}-${state}`, submittedAt, hasComments: false });
// As the host reads a pull request that nobody has reviewed yet.
const facts = (over: Partial<Facts> = {}): Facts => ({
  number: 7, url: URL, headSha: HEAD, additions: 1, deletions: 1, changedFiles: 1, mergedAt: null, canMerge: true, hasConflict: false,
  changesRequested: false, approvedSha: null, reviews: [], checks: { state: "passed", failed: [] }, checksError: null, readySha: null, ...over,
});
const shown = (status: Status, over: Partial<Facts> = {}, source: "host" | "report" = "host") =>
  shownPullRequest({ pullRequest: facts(over), status: { status, source } });
const kinds = (lines: PullRequestLine[]) => lines.map(({ kind }) => kind);
const requested = { changesRequested: true, reviews: [review("changes_requested")] };
const failed = (...names: string[]) => ({ checks: { state: "failed", failed: names.map((name) => ({ name, url: `https://ci.example/${name}` })) } });
// Everything that can stand below a label.
const everything = { ...requested, ...failed("build"), hasConflict: true, approvedSha: OLDER };

describe("the label", () => {
  it.each([
    ["merged", "merged", { ...requested, approvedSha: HEAD }],
    ["closed", "closed", { ...requested, approvedSha: HEAD }],
    ["draft", "draft", { ...requested, approvedSha: HEAD }],
    ["open", "changes_requested", requested],
    ["approved", "changes_requested", { ...requested, approvedSha: HEAD }],
    ["approved", "ready", { approvedSha: HEAD }],
    ["open", "ready", { approvedSha: HEAD }],
    ["approved", "approved", { approvedSha: HEAD, canMerge: false }],
    ["approved", "approved", { approvedSha: HEAD, canMerge: null }],
    // The host doesn't know for a moment: what was ready stays ready, and only for the same commit.
    ["approved", "ready", { approvedSha: HEAD, canMerge: null, readySha: HEAD }],
    ["approved", "approved", { approvedSha: HEAD, canMerge: null, readySha: OLDER }],
    ["approved", "waiting_for_review", { approvedSha: OLDER }],
    ["approved", "waiting_for_review", {}],
    ["open", "waiting_for_review", {}],
    // Not read since Chorus knows reviews.
    ["approved", "approved", { changesRequested: null }],
    ["open", "waiting_for_review", { changesRequested: null }],
  ] as [Status, PullRequestLabel, Partial<Facts>][])("status %s is shown as %s with %j", (status, label, over) => {
    expect(shown(status, over).label).toBe(label);
  });

  it("of a report, only the status counts", () => {
    for (const [status, label] of [["draft", "draft"], ["open", "waiting_for_review"], ["approved", "approved"], ["merged", "merged"], ["closed", "closed"]] as const) {
      expect(shown(status, { ...everything, approvedSha: HEAD }, "report")).toEqual({ label, lines: [] });
    }
  });

  it("is missing without a pull request or a known status", () => {
    expect(shownPullRequest({ pullRequest: null, status: { status: null, source: null } })).toEqual({ label: null, lines: [] });
    expect(shownPullRequest({ pullRequest: facts(everything), status: { status: null, source: null } })).toEqual({ label: null, lines: [] });
  });
});

describe("the lines", () => {
  it("stand in this order, and only for what the label doesn't say", () => {
    expect(kinds(shown("open", everything).lines)).toEqual(["checks_failed", "conflict"]);
    expect(kinds(shown("open", { ...everything, changesRequested: false }).lines)).toEqual(["checks_failed", "conflict", "older_approval"]);
    expect(kinds(shown("draft", everything).lines)).toEqual(["changes_requested", "checks_failed", "conflict"]);
    expect(kinds(shown("open").lines)).toEqual([]);
  });

  it("are left out once the pull request is ready, merged or closed", () => {
    expect(shown("approved", { ...failed("optional"), approvedSha: HEAD }).lines).toEqual([]);
    for (const status of ["merged", "closed"] as const) expect(shown(status, everything).lines).toEqual([]);
  });

  it("name the first three failed checks and count the others", () => {
    const [line] = shown("open", failed("build", "test", "lint", "docs", "e2e")).lines;
    expect(line).toEqual({
      kind: "checks_failed", count: 5, more: 2, named: ["build", "test", "lint"].map((name) => ({ name, url: `https://ci.example/${name}` })),
    });
    expect(shown("open", failed("build", "test", "lint")).lines[0]).toMatchObject({ count: 3, more: 0 });
  });

  it.each([
    ["checks_running", { checks: { state: "running", failed: [] } }],
    ["checks_unreadable", { checks: null, checksError: "no_permission" }],
    // One of the two permissions is missing: what the other one shows isn't the whole truth.
    ["checks_unreadable", { checks: { state: "passed", failed: [] }, checksError: "no_permission" }],
    ["checks_unreadable", { checks: null, checksError: "timeout" }],
    ["checks_running", { checks: { state: "running", failed: [] }, checksError: "timeout" }],
  ] as [PullRequestLine["kind"], Partial<Facts>][])("say %s for %j", (kind, over) => {
    expect(kinds(shown("open", over).lines)).toEqual([kind]);
  });

  it.each([{ checks: null }, { checks: { state: "none", failed: [] } }, { hasConflict: null }])("say nothing about what isn't known yet: %j", (over) => {
    expect(shown("open", over).lines).toEqual([]);
  });

  it("name the commit of an older approval", () => {
    expect(shown("approved", { approvedSha: OLDER }).lines).toEqual([{ kind: "older_approval", sha: OLDER }]);
  });

  it("say that the host has to allow the merge only when nothing else explains why it isn't ready", () => {
    expect(kinds(shown("approved", { approvedSha: HEAD, canMerge: false }).lines)).toEqual(["waiting_for_host"]);
    expect(kinds(shown("approved", { approvedSha: HEAD, canMerge: false, hasConflict: true }).lines)).toEqual(["conflict"]);
  });

  it("say nothing about the host for a record that wasn't read since Chorus knows reviews", () => {
    expect(shown("approved", { changesRequested: null, canMerge: null })).toEqual({ label: "approved", lines: [] });
  });

  it("name who requested changes on a draft, or nobody when that review isn't known", () => {
    expect(shown("draft", requested).lines).toEqual([{ kind: "changes_requested", by: "mona-lee", url: `${URL}#review-mona-lee-changes_requested` }]);
    expect(shown("draft", { changesRequested: true }).lines).toEqual([{ kind: "changes_requested", by: null, url: null }]);
  });
});

describe("a shared pull request", () => {
  const lines = (state: Parameters<typeof shownPullRequest>[1], over: Partial<Facts> = everything) =>
    kinds(shownPullRequest({ pullRequest: facts(over), status: { status: "open", source: "host" } }, state).lines);

  it("gets the lines that its review state doesn't say", () => {
    expect(lines("in_review")).toEqual(["changes_requested", "checks_failed", "conflict", "older_approval"]);
    for (const state of ["draft", "not_finished", "new_commits"] as const) expect(lines(state)).toEqual(["changes_requested", "checks_failed", "conflict"]);
    for (const state of ["ready", "merged", "closed", "unknown"] as const) expect(lines(state)).toEqual([]);
  });

  it("leaves the wait for the host to its review state", () => {
    expect(lines("in_review", { approvedSha: HEAD, canMerge: false })).toEqual([]);
  });
});

describe("the request for changes that still counts", () => {
  it("is the newest one of a reviewer who didn't approve later", () => {
    const old = review("changes_requested", "ann"), other = review("changes_requested", "ben");
    expect(openRequest([review("approved", "ann"), old])).toBeNull();
    expect(openRequest([review("commented", "ann"), old])).toBe(old);
    expect(openRequest([review("approved", "ann"), other, old])).toBe(other);
    expect(openRequest([old, review("approved", "ann")])).toBe(old);
    expect(openRequest([])).toBeNull();
  });
});

it("the pull request that a task waits for has the same labels", () => {
  expect((["draft", "open", "changes_requested", "approved", "closed", null] as const).map((status) => awaitedLabel({ status })))
    .toEqual(["draft", "waiting_for_review", "changes_requested", "approved", "closed", null]);
});
