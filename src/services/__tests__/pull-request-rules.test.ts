import { describe, expect, it } from "vitest";
import type { PullRequestReview } from "@/services/git-hosts/provider";
import {
  approvalWithComments, assumptionMarks, changeRequests, clearedMarks, marksAfter, newsOf, NOTHING_TOLD, otherReviews, quietMarks, readyMarks, readyState,
  type PullRequestNews, type Told, type WatchedFacts,
} from "../pull-request-rules";

const [A, B] = ["a", "b"].map((digit) => digit.repeat(40));
const at = (minute: number) => new Date(Date.UTC(2026, 11, 31, 12, minute));
const review = (minute: number, state: PullRequestReview["state"], over: Partial<PullRequestReview> = {}): PullRequestReview => ({
  id: `${minute}`, author: "dana-r", state, hasComments: state !== "approved", submittedAt: at(minute), url: `https://forge.test/r/${minute}`, ...over,
});
const facts = (over: Partial<WatchedFacts> = {}): WatchedFacts => ({
  status: "open", fromHost: true, headSha: A, canMerge: true, hasConflict: false, changesRequested: false, approvedSha: null, approvalUnread: false, reviews: [],
  checksState: null, checksSha: null, checksFailed: [], ...over,
});
const told = (over: Partial<Told> = {}): Told => ({ ...NOTHING_TOLD, startedAt: at(0), ...over });
const news = (of: Partial<WatchedFacts>, before: Partial<Told> = {}, finished = false, to: "agent" | "person" = "agent") => newsOf(facts(of), told(before), finished, to);

const REQUESTED = { changesRequested: true, reviews: [review(1, "changes_requested")] };
const FAILED = { checksState: "failed", checksSha: A, checksFailed: [{ name: "build", url: null }] };
/** One line for each row of the table in the tech design. */
const ROWS: [PullRequestNews, Partial<WatchedFacts>, Partial<Told>][] = [
  ["changes_requested", REQUESTED, { changesToldSha: A, reviewToldAt: at(1) }],
  ["review", { reviews: [review(1, "commented")] }, { reviewToldAt: at(1) }],
  ["conflict", { hasConflict: true }, { conflictToldSha: A }],
  ["checks_failed", FAILED, { checksToldSha: A }],
  ["approved", { approvedSha: A }, { approvedToldSha: A }],
  ["merged", { status: "merged" }, { finishedTold: "merged" }],
  ["closed", { status: "closed" }, { finishedTold: "closed" }],
];

describe("what is new", () => {
  it.each(ROWS)("%s is told once", (kind, now, after) => {
    expect(news(now)).toEqual([kind]);
    const marks = marksAfter(facts(now), told(), [kind]);
    expect(marks).toMatchObject(after);
    expect(newsOf(facts(now), { ...told(), ...marks }, false)).toEqual([]);
  });

  it.each(ROWS)("%s: after the work is finished, only what still needs work is told", (kind, now) => {
    expect(news(now, {}, true)).toEqual(["approved", "merged", "closed"].includes(kind) ? [] : [kind]);
  });

  it.each(ROWS)("%s: a person isn't told about an approval or a merge", (kind, now) => {
    expect(news(now, {}, false, "person")).toEqual(kind === "approved" || kind === "merged" ? [] : [kind]);
  });

  it("several things at once are one list, the most important first", () => {
    const now = { ...REQUESTED, ...FAILED, hasConflict: true, reviews: [review(3, "commented"), review(2, "changes_requested")] };
    expect(news(now)).toEqual(["changes_requested", "review", "conflict", "checks_failed"]);
  });

  it.each([["merged"], ["closed"]] as const)("%s: never comes with something to fix", (status) => {
    expect(news({ ...REQUESTED, ...FAILED, hasConflict: true, status })).toEqual([status]);
  });

  it("a draft gets reviews, conflicts, failed checks and approvals", () => {
    expect(news({ ...REQUESTED, ...FAILED, hasConflict: true, status: "draft" })).toEqual(["changes_requested", "conflict", "checks_failed"]);
    expect(news({ status: "draft", approvedSha: A })).toEqual(["approved"]);
  });

  it("a push while changes are still requested tells nothing until somebody requests changes again", () => {
    const before = { changesToldSha: A, reviewToldAt: at(1) };
    expect(news({ ...REQUESTED, headSha: B }, before)).toEqual([]);
    expect(news({ ...REQUESTED, headSha: B, reviews: [review(5, "changes_requested"), review(1, "changes_requested")] }, before)).toEqual(["changes_requested"]);
    // A comment is not a request.
    expect(news({ ...REQUESTED, headSha: B, reviews: [review(5, "commented"), review(1, "changes_requested")] }, before)).toEqual(["review"]);
  });

  it("a request whose reviewer approved later is neither news nor named", () => {
    const [first, withdrawn] = [review(1, "changes_requested"), review(5, "changes_requested", { author: "lee", hasComments: false })];
    const now = { changesRequested: true, reviews: [review(6, "approved", { author: "lee" }), withdrawn, first] };
    expect(news({ ...now, headSha: B }, { changesToldSha: A, reviewToldAt: at(1) })).toEqual([]);
    expect(changeRequests(facts(now), told())).toEqual([first]);
    expect(changeRequests(facts(now), told({ reviewToldAt: at(1) }))).toEqual([first]);
    // A later comment doesn't withdraw it, and a request after the approval counts.
    const again = review(7, "changes_requested", { author: "lee" });
    expect(changeRequests(facts({ reviews: [review(8, "commented", { author: "lee" }), again, ...now.reviews] }), told({ reviewToldAt: at(1) }))).toEqual([again]);
  });

  it("a second request for the same commit is told as a review", () => {
    const reviews = [review(5, "changes_requested", { author: "lee" }), review(1, "changes_requested")];
    expect(news({ changesRequested: true, reviews }, { changesToldSha: A, reviewToldAt: at(1) })).toEqual(["review"]);
  });

  it("a review without comments isn't news, and an older commit's checks and approval aren't either", () => {
    expect(news({ reviews: [review(1, "commented", { hasComments: false })] })).toEqual([]);
    expect(news({ ...FAILED, checksSha: B })).toEqual([]);
    expect(news({ approvedSha: B })).toEqual([]);
  });

  it("an approval is no news while another reviewer requests changes", () => {
    expect(news({ ...REQUESTED, approvedSha: A }, { changesToldSha: A, reviewToldAt: at(1) })).toEqual([]);
  });

  it.each<[string, Partial<WatchedFacts>]>([
    ["a report instead of the host's answer", { fromHost: false }], ["an unknown status", { status: "unknown" }], ["an unknown commit", { headSha: null }],
  ])("nothing with %s", (_name, over) => {
    expect(news({ ...REQUESTED, ...FAILED, hasConflict: true, ...over })).toEqual([]);
  });

  it("a merge after a close that was told is told", () => {
    expect(news({ status: "merged" }, { finishedTold: "closed" })).toEqual(["merged"]);
  });

  it("each review is named once: as a request, as an approval with comments, or on its own line", () => {
    const [request, comment, approval] = [review(1, "changes_requested"), review(2, "commented"), review(3, "approved", { hasComments: true, author: "lee" })];
    const requested = facts({ changesRequested: true, reviews: [comment, request] });
    expect(changeRequests(requested, told())).toEqual([request]);
    expect(otherReviews(requested, told(), ["changes_requested", "review"])).toEqual([comment]);
    const approved = facts({ approvedSha: A, reviews: [approval, comment] });
    expect(newsOf(approved, told(), false)).toEqual(["review", "approved"]);
    expect(approvalWithComments(approved, told())).toEqual(approval);
    expect(otherReviews(approved, told(), ["review", "approved"])).toEqual([comment]);
    // Named by the approval alone, so it is no news of its own.
    expect(newsOf(facts({ approvedSha: A, reviews: [approval] }), told(), false)).toEqual(["approved"]);
  });
});

describe("what is cleared", () => {
  it("a second conflict on the same commit is told", () => {
    const before = told({ conflictToldSha: A });
    expect(clearedMarks(facts({ hasConflict: false }), before)).toEqual({ conflictToldSha: null });
    expect(newsOf(facts({ hasConflict: true }), { ...before, conflictToldSha: null }, false)).toEqual(["conflict"]);
  });
  it("an unknown conflict clears nothing, and neither does a report", () => {
    expect(clearedMarks(facts({ hasConflict: null }), told({ conflictToldSha: A }))).toEqual({});
    expect(clearedMarks(facts({ hasConflict: false, fromHost: false }), told({ conflictToldSha: A }))).toEqual({});
  });
  it("a pull request that is opened again can be closed again", () => {
    expect(clearedMarks(facts(), told({ finishedTold: "closed" }))).toEqual({ finishedTold: null });
    expect(clearedMarks(facts({ status: "unknown" }), told({ finishedTold: "closed" }))).toEqual({});
  });
});

describe("a second approval of the same commit", () => {
  const before = told({ approvedToldSha: A, reviewToldAt: at(1) });
  it("is told after requested changes", () => {
    expect(clearedMarks(facts(REQUESTED), before)).toEqual({ approvedToldSha: null });
    expect(newsOf(facts({ approvedSha: A }), { ...before, approvedToldSha: null }, false)).toEqual(["approved"]);
  });
  it("is told together with a request that came and went between two passes", () => {
    const now = facts({ approvedSha: A, reviews: [review(3, "approved"), review(2, "changes_requested")] });
    const cleared = { ...before, ...clearedMarks(now, before) };
    expect(newsOf(now, cleared, false)).toEqual(["review", "approved"]);
    const after = { ...cleared, ...marksAfter(now, cleared, ["review", "approved"]) };
    expect([clearedMarks(now, after), newsOf(now, after, false)]).toEqual([{}, []]);
  });
  it("isn't told without such a request", () => {
    expect(clearedMarks(facts({ approvedSha: A, reviews: [review(3, "approved"), review(1, "changes_requested")] }), before)).toEqual({});
  });
});

describe("the quiet start", () => {
  const quiet = (over: Partial<WatchedFacts>) => ({ ...told(), ...quietMarks(facts(over), told()) });
  it.each(ROWS)("%s from before is not told", (_kind, now) => {
    expect(newsOf(facts(now), quiet(now), false)).toEqual([]);
  });
  it.each<[string, Partial<WatchedFacts>]>([["a conflict", { hasConflict: true }], ["failed checks", FAILED]])("%s that the host works out later isn't told for that commit, but for the next one", (_name, later) => {
    const marks = quiet({ hasConflict: null });
    expect(newsOf(facts(later), marks, false)).toEqual([]);
    expect(newsOf(facts({ ...later, headSha: B, ...(later.checksSha && { checksSha: B }) }), marks, false)).toHaveLength(1);
  });
  it("an approval whose commit isn't known counts as told for the newest commit, also on a draft", () => {
    const draft = { status: "draft", canMerge: false } as const;
    const marks = quiet({ ...draft, approvalUnread: true });
    expect(newsOf(facts({ ...draft, approvedSha: A }), marks, false)).toEqual([]);
    expect(newsOf(facts({ ...draft, headSha: B, approvedSha: B }), marks, false)).toEqual(["approved"]);
  });
  it("the first approval after it is told, also when somebody had approved and that didn't count yet", () => {
    const marks = quiet({ status: "draft", reviews: [review(1, "approved")] });
    expect(newsOf(facts({ status: "draft", approvedSha: A }), marks, false)).toEqual(["approved"]);
  });
  it("readiness counts as told when the merge is allowed or not known yet", () => {
    expect(quiet({ approvedSha: A })).toMatchObject({ readyToldSha: A, readyAssumed: false });
    expect(quiet({ approvedSha: A, canMerge: null })).toMatchObject({ readyToldSha: A, readyAssumed: true });
    expect(quiet({ approvalUnread: true })).toMatchObject({ readyToldSha: A, readyAssumed: true });
    expect(quiet({ approvedSha: A, canMerge: false })).toMatchObject({ readyToldSha: null, readyAssumed: false });
    expect(quiet({ approvedSha: B })).toMatchObject({ readyToldSha: null, readyAssumed: false });
  });
  it("what was told without a connection stays told and isn't assumed", () => {
    for (const canMerge of [null, false]) expect(quietMarks(facts({ approvedSha: A, canMerge }), told({ readyToldSha: A }))).toMatchObject({ readyToldSha: A, readyAssumed: false });
  });
  it("an approval that turns out to be for an older commit takes back what was assumed", () => {
    const marks = quiet({ approvalUnread: true });
    const now = facts({ approvedSha: B });
    const after = { ...marks, ...clearedMarks(now, marks), ...assumptionMarks(now, readyState(now), marks) };
    expect(after).toMatchObject({ approvedToldSha: null, readyToldSha: null, readyAssumed: false });
    expect(newsOf(facts({ approvedSha: A }), after, false)).toEqual(["approved"]);
  });
  it.each<[string, Partial<WatchedFacts>]>([["changes are requested", REQUESTED], ["it is a draft", { status: "draft" }]])("readiness doesn't count as told while %s", (_name, over) => {
    for (const canMerge of [true, null]) expect(quiet({ approvedSha: A, canMerge, ...over })).toMatchObject({ readyToldSha: null, readyAssumed: false });
  });
});

describe("whether it can be merged", () => {
  const missing = (over: Partial<WatchedFacts>) => readyState(facts(over));
  it("only when the host allows it and the newest commit is approved", () => {
    expect(missing({ approvedSha: A })).toEqual({ ready: true, missing: [] });
    expect(missing({ approvedSha: B })).toEqual({ ready: false, missing: ["approval_of_newest_commit"] });
    expect(missing({})).toEqual({ ready: false, missing: ["approval"] });
    expect(missing({ approvedSha: A, changesRequested: true })).toEqual({ ready: false, missing: ["changes_requested"] });
    expect(missing({ approvedSha: A, status: "draft" })).toEqual({ ready: false, missing: ["draft"] });
    expect(missing({ approvedSha: A, canMerge: false })).toEqual({ ready: false, missing: ["merge_not_allowed"] });
    expect(missing({ approvedSha: A, canMerge: null })).toEqual({ ready: false, missing: ["merge_unknown"] });
    expect(missing({ status: "unknown" })).toEqual({ ready: false, missing: ["status_unknown"] });
    expect(missing({ status: "merged", approvedSha: A })).toEqual({ ready: false, missing: [] });
  });

  it("remembers since when, keeps it while the host doesn't know, and forgets it otherwise", () => {
    const ready = readyState(facts({ approvedSha: A }));
    const since = told({ readySha: A, readySince: at(1) });
    expect(readyMarks(ready, A, told(), at(1))).toEqual({ readySha: A, readySince: at(1) });
    expect(readyMarks(ready, A, since, at(9))).toEqual({});
    expect(readyMarks(ready, B, since, at(9))).toEqual({ readySha: B, readySince: at(9) });
    expect(readyMarks({ ready: false, missing: ["merge_unknown"] }, A, since, at(9))).toEqual({});
    const gone = { readySha: null, readySince: null };
    expect(readyMarks({ ready: false, missing: ["merge_unknown"] }, B, since, at(9))).toEqual(gone);
    expect(readyMarks({ ready: false, missing: ["draft", "merge_unknown"] }, A, since, at(9))).toEqual(gone);
    expect(readyMarks({ ready: false, missing: [] }, A, since, at(9))).toEqual(gone);
    expect(readyMarks({ ready: false, missing: ["approval"] }, A, told(), at(9))).toEqual({});
  });
  it("what the quiet start assumed ends when it is ready, and is taken back when the host says something else", () => {
    const after = (over: Partial<WatchedFacts>, before: Partial<Told> = { readyToldSha: A, readyAssumed: true }) => {
      const now = facts({ approvedSha: A, ...over });
      return assumptionMarks(now, readyState(now), told(before));
    };
    const wrong = { readyAssumed: false, readyToldSha: null };
    expect(after({})).toEqual({ readyAssumed: false });
    expect([after({ canMerge: false }), after({ canMerge: null, ...REQUESTED }), after({ approvedSha: B })]).toEqual([wrong, wrong, wrong]);
    for (const unclear of [{ canMerge: null }, { canMerge: null, status: "unknown" }, { approvedSha: null, approvalUnread: true }] as const) expect(after(unclear)).toEqual({});
    expect(after({ canMerge: false }, { readyToldSha: A })).toEqual({});
  });
});
