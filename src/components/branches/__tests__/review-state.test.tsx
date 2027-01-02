// @vitest-environment jsdom
// The review state of shared pull requests in "Branches and PRs". Every state comes from the server; nothing is worked out here.
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), live: new Map<string, () => void>(), ofType: new Map<string, (event: { entityUuid: string }) => void>() }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.fetch }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (type: string, uuid: string, onEvent: () => void) => { mocks.live.set(`${type}:${uuid}`, onEvent); },
  useRealtimeEntityTypeEvent: (types: string[], onEvent: (event: { entityUuid: string }) => void) => { for (const type of types) mocks.ofType.set(type, onEvent); },
}));

import { ProjectAccessProvider } from "@/contexts/project-access-context";
import { withProductName } from "@/i18n/product-name";
import { PRODUCT_NAME } from "@/lib/brand";
import type { PrState } from "@/services/pull-request-review.service";
import type { IdeaReviewView, PullRequestReviewView } from "@/services/pull-request-review-view.service";
import { BranchesSection, type RecordView } from "../branches-section";

const LOCALES = ([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as [string, typeof en][]).map(([locale, messages]) => [locale, withProductName(messages)] as [string, typeof en]);
const AT = "2026-12-18T09:02:00.000Z";
const date = (locale = "en") => new Date(AT).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const record = (number: number | null, over: Partial<RecordView> = {}): RecordView => ({
  uuid: `r${number}`, branch: "idea/3f9c2a1b-csv", branchUrl: null, finished: false, createdAt: AT, tasks: [],
  status: { status: number === null ? null : "open", source: number === null ? null : "host", at: ago(2), by: null, problem: null },
  pullRequest: number === null ? null : {
    number, url: `https://github.com/acme/web/pull/${number}`, headSha: null, additions: null, deletions: null, changedFiles: null, mergedAt: null, canMerge: null,
    hasConflict: null, changesRequested: null, approvedSha: null, reviews: [], checks: null, checksError: null, readySha: null,
  }, ...over,
});
const repository = (repo: string, branches: RecordView[]) => ({ uuid: `repo-${repo}`, hostId: "github", repo, url: `https://github.com/${repo}`, branches });

const NOTHING: PullRequestReviewView["group"] = { tasks: { finished: 3, total: 3 }, canLeaveDraft: false, missing: [], missingPullRequests: [] };
type Over = Partial<Omit<PullRequestReviewView, "group">> & { group?: Partial<PullRequestReviewView["group"]> };
const review = (state: PrState, { group, ...over }: Over = {}, number = 1): PullRequestReviewView => ({
  branchUuid: `r${number}`, state, source: "host", at: ago(2), by: null, reviewedSha: null, reviewedAt: null, reviewedBy: null, size: null,
  group: { ...NOTHING, ...group }, ...over,
});
const passed = { reviewedSha: "a1b2c3d4e5f60718293a4b5c6d7e8f9001122334", reviewedAt: AT, reviewedBy: { type: "agent", uuid: "a1", name: "Homer" } } satisfies Over;
const SIZE_LIMITS = { lines: 10_000, files: 150 };
const oneSection = (repositories: ReturnType<typeof repository>[]): IdeaReviewView["sections"] =>
  [{ taskSet: null, other: false, repositories: repositories.map(({ uuid, branches }) => ({ uuid, branchUuids: branches.map((branch) => branch.uuid) })) }];

type Data = { repositories: ReturnType<typeof repository>[]; review?: unknown };
let stored: Data;
const ideaData = (pullRequests: PullRequestReviewView[], over: Partial<IdeaReviewView> = {}, repositories = [repository("acme/web", pullRequests.map((_, index) => record(index + 1)))]): Data =>
  ({ repositories, review: { sections: oneSection(repositories), pullRequests, needsAssignee: false, sizeLimits: SIZE_LIMITS, ...over } });

async function show(data: Data, { type = "idea", locale: [locale, messages] = LOCALES[0] }: { type?: "idea" | "task"; locale?: [string, object] } = {}) {
  stored = data;
  const view = render(
    <NextIntlClientProvider locale={locale} messages={messages as typeof en} timeZone="UTC">
      <ProjectAccessProvider accessLevel="viewer"><BranchesSection targetType={type} targetUuid="x1" /></ProjectAccessProvider>
    </NextIntlClientProvider>,
  );
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  return view;
}
/** Each record. The lists of what is missing are inside one. */
const rows = (repo = "acme/web") => [...screen.getByRole("region", { name: repo }).querySelectorAll<HTMLElement>(":scope > ul > li")];
const showOne = async (state: PrState, over: Over = {}, options?: Parameters<typeof show>[1]) => {
  await show(ideaData([review(state, over)]), options);
  return rows()[0];
};

beforeEach(() => {
  mocks.live.clear();
  mocks.ofType.clear();
  mocks.fetch.mockReset().mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: stored }) }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the state of a pull request", () => {
  it.each<[PrState, string, string, string]>([
    ["unknown", "Not checked yet", "border-dashed", "lucide-clock"],
    ["draft", "Draft", "bg-secondary", "lucide-git-pull-request-draft"],
    ["not_finished", "Not finished", "bg-warning-surface", "lucide-triangle-alert"],
    ["new_commits", "New commits not reviewed yet", "bg-warning-surface", "lucide-git-commit-horizontal"],
    ["in_review", "In review", "bg-status-open-surface", "lucide-eye"],
    ["ready", "Ready to merge", "bg-success-surface", "lucide-circle-check"],
    ["merged", "Merged", "bg-status-done-surface", "lucide-git-merge"],
    ["closed", "Closed", "bg-status-closed-surface", "lucide-git-pull-request-closed"],
  ])("%s is said in text, the color of its meaning and an icon", async (state, text, color, icon) => {
    const badges = within(await showOne(state)).getAllByText(text).filter((found) => found.dataset.slot === "badge");
    expect(badges).toHaveLength(1);
    expect(badges[0].className.split(" ")).toContain(color);
    // A state is a pill with an outline, text and fill of one family. The roles have their own values for the dark theme.
    const family = color.replace(/^bg-|-surface$/g, "");
    if (state === "draft") expect(badges[0]).toHaveClass("border-border", "text-muted-foreground");
    else if (state !== "unknown") expect(badges[0]).toHaveClass(`border-${family}-border`, `text-${family}-text`);
    expect(badges[0].className).not.toMatch(/border-0|\[#|dark:(?:bg|text|border)-/);
    expect(badges[0].querySelector("svg")).toHaveClass(icon);
  });

  it("replaces the plain status, and shows only what the server says", async () => {
    // The record says open and approved, the server says the opposite of what that suggests.
    const data = ideaData([review("not_finished")]);
    data.repositories[0].branches[0].status.status = "approved";
    await show(data);
    expect(rows()[0]).toHaveTextContent("Not finished");
    expect(rows()[0]).not.toHaveTextContent("Approved");
    expect(rows()[0]).not.toHaveTextContent("Missing");
  });

  it.each<[PrState, boolean]>([["merged", true], ["closed", true], ["ready", false], ["draft", false]])("%s: finished is %s", async (state, finished) => {
    const row = await showOne(state);
    expect(within(row).getByText("idea/3f9c2a1b-csv")).toHaveClass(finished ? "text-muted-foreground" : "text-foreground");
    expect(within(row).queryByText("Current") === null).toBe(finished);
  });
});

describe("the \"Current\" badge", () => {
  const rowsOf = async (...records: RecordView[]) => {
    await show(ideaData([review("in_review")], {}, [repository("acme/web", [record(1), ...records])]));
    return rows();
  };

  it("is not on a pull request of its own, whose label says the same", async () => {
    const [, own] = await rowsOf(record(2));
    expect(own).toHaveTextContent("Waiting for review");
    expect(within(own).queryByText("Current")).toBeNull();
  });

  it("is on a shared pull request in use", async () => {
    const [shared] = await rowsOf(record(2));
    expect(within(shared).getByText("Current")).toBeInTheDocument();
  });

  it("is on a branch without a pull request", async () => {
    const [, branch] = await rowsOf(record(null));
    expect(branch).toHaveTextContent("No PR yet");
    expect(within(branch).getByText("Current")).toBeInTheDocument();
  });
});

describe("what is missing", () => {
  const everything = {
    tasks: { finished: 1, total: 3 }, missing: ["tasks_open", "pull_request", "final_review", "new_commits"],
    missingPullRequests: [{ repository: "acme/api", closed: false }, { repository: "acme/kit", closed: true }],
  } satisfies Partial<PullRequestReviewView["group"]>;
  const missingLines = (row: HTMLElement) => within(row).getAllByRole("listitem").map((item) => item.textContent);

  it.each<[PrState, string]>([["draft", "Missing before it can leave draft:"], ["not_finished", "Out of draft, but not finished. Missing:"]])("%s lists every reason", async (state, heading) => {
    const row = await showOne(state, { group: everything });
    expect(row).toHaveTextContent(heading);
    expect(missingLines(row)).toEqual([
      "2 of 3 tasks are not finished", "Final review missing", "New commits not reviewed yet", "acme/api has a branch without a PR", "acme/kit has only a closed PR. It needs a new one.",
    ]);
  });

  it.each([[1, 2, "1 of 2 tasks is not finished"], [0, 1, "1 of 1 task is not finished"]])("%i of %i tasks finished reads well", async (finished, total, text) => {
    expect(missingLines(await showOne("draft", { group: { tasks: { finished, total }, missing: ["tasks_open"] } }))).toEqual([text]);
  });

  it("says that a draft can leave draft", async () => {
    const row = await showOne("draft", { ...passed, group: { canLeaveDraft: true } });
    expect(row).toHaveTextContent("Nothing is missing. The idea's assigned agent takes all PRs of this branch out of draft together.");
    expect(row).not.toHaveTextContent("Missing before");
  });

  it.each<PrState>(["unknown", "new_commits", "in_review", "ready", "merged", "closed"])("%s says nothing about it", async (state) => {
    expect(within(await showOne(state, { group: everything })).queryAllByRole("listitem")).toEqual([]);
  });
});

describe("the final review and the source", () => {
  it("says when it passed, at which commit and who recorded it", async () => {
    const row = await showOne("ready", passed);
    expect(row).toHaveTextContent(`Final review passed · ${date()} · commit a1b2c3d · recorded by Homer`);
    expect(row.querySelector("time")).toHaveAttribute("datetime", AT);
  });

  it("leaves out a name that is not known", async () => {
    const row = await showOne("ready", { ...passed, reviewedBy: { ...passed.reviewedBy, name: null } });
    expect(row).toHaveTextContent(`Final review passed · ${date()} · commit a1b2c3d`);
    expect(row).not.toHaveTextContent("recorded by");
  });

  it("names who reported a fact that the Git host didn't give", async () => {
    expect(await showOne("ready", { source: "report", by: { type: "agent", uuid: "a1", name: "Marge" }, at: ago(180) })).toHaveTextContent("Reported by Marge · 3 h ago");
    cleanup();
    expect(await showOne("ready")).toHaveTextContent("GitHub · 2 min ago");
  });

  it("gives no source for a pull request that nobody has checked", async () => {
    expect(await showOne("unknown")).not.toHaveTextContent("min ago");
  });

  it("in review: waits for the host, or says that an approval can't be seen", async () => {
    expect(await showOne("in_review")).toHaveTextContent("Waiting for GitHub to allow the merge.");
    cleanup();
    const row = await showOne("in_review", { source: "report", by: passed.reviewedBy });
    expect(row).toHaveTextContent("An approval on GitHub shows here only when an agent reports again. Connecting GitHub to this repository keeps it current.");
    expect(row).not.toHaveTextContent("Waiting for");
  });
});

describe("the size", () => {
  it("names both numbers and both limits in words", async () => {
    const row = await showOne("draft", { size: { lines: 12_480, files: 163, tooLarge: true } });
    expect(row).toHaveTextContent(`Large PR: 12,480 changed lines in 163 files. ${PRODUCT_NAME} warns at 10,000 changed lines or 150 files. To split it, ask the idea's assigned agent.`);
  });

  it("says nothing while the server doesn't call it too large", async () => {
    expect(await showOne("draft", { size: { lines: 12_480, files: 163, tooLarge: false } })).not.toHaveTextContent("Large PR");
  });
});

describe("an idea's sections", () => {
  it("one for each set, then the other pull requests, with a repository in each that has records there", async () => {
    const repositories = [repository("acme/web", [record(1), record(2), record(3)]), repository("acme/api", [record(4)])];
    await show(ideaData([review("merged"), review("draft", {}, 2), review("ready", {}, 4)], { sections: [
      { taskSet: { position: 1, title: "Library" }, other: false, repositories: [{ uuid: "repo-acme/web", branchUuids: ["r1"] }] },
      { taskSet: { position: 2, title: "App" }, other: false, repositories: [{ uuid: "repo-acme/web", branchUuids: ["r2"] }, { uuid: "repo-acme/api", branchUuids: ["r4"] }] },
      { taskSet: null, other: true, repositories: [{ uuid: "repo-acme/web", branchUuids: ["r3"] }] },
    ] }, repositories));
    const sections = screen.getAllByRole("group").map((group) => [
      document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent,
      within(group).getAllByRole("region").map((region) => `${region.getAttribute("aria-label")}: ${within(region).getAllByRole("link", { name: /^PR/ }).map((link) => link.textContent).join()}`),
    ]);
    expect(sections).toEqual([
      ["Set 1Library", ["acme/web: PR #1"]], ["Set 2App", ["acme/web: PR #2", "acme/api: PR #4"]], ["Other PRs", ["acme/web: PR #3"]],
    ]);
    // It is on no shared branch, so it has the label of a pull request of its own.
    expect(within(screen.getByRole("group", { name: "Other PRs" })).getByText("Waiting for review")).toBeInTheDocument();
  });

  it("without sets there is no heading", async () => {
    await showOne("draft");
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("says that nobody is assigned", async () => {
    await show(ideaData([review("draft")], { needsAssignee: true }));
    expect(screen.getByRole("note")).toHaveTextContent("Nobody is assigned to this idea. Someone must be, because nobody else can record the final review.");
    cleanup();
    await showOne("draft");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("an idea without a shared branch looks as before", async () => {
    const repositories = [repository("acme/web", [record(1)]), repository("acme/api", [record(2, { status: { ...record(2).status, status: "merged" }, finished: true })])];
    const html = async (data: Data) => { const { container } = await show(data); const found = container.innerHTML; cleanup(); return found; };
    const before = await html({ repositories });
    expect(await html({ repositories, review: null })).toBe(before);
    expect(before).toContain("Open");
  });
});

describe("a task", () => {
  it("shows only the state and the source of its own pull request", async () => {
    const { branchUuid, state, source, at, by } = review("not_finished", { source: "report", by: passed.reviewedBy, at: ago(60) });
    await show({ repositories: [repository("acme/web", [record(1)])], review: { pullRequests: [{ branchUuid, state, source, at, by }] } }, { type: "task" });
    expect(rows().map((row) => row.textContent)).toEqual(["idea/3f9c2a1b-csvNot finishedPR #1Reported by Homer · 1 h ago"]);
    expect(screen.queryByRole("group")).toBeNull();
  });
});

it("a live update shows the new state", async () => {
  await show(ideaData([review("ready")]));
  stored = ideaData([review("merged")]);
  await act(async () => mocks.live.get("idea:x1")!());
  expect(rows()[0]).toHaveTextContent("Merged");
  expect(rows()[0]).not.toHaveTextContent("Ready to merge");
});

describe("a change elsewhere that decides the state", () => {
  const happens = (type: string, entityUuid: string) => act(async () => mocks.ofType.get(type)?.({ entityUuid }));
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });

  it("an idea's page shows a task that finished", async () => {
    const waitsFor = (finished: number) => ideaData([review("draft", { group: { tasks: { finished, total: 3 }, missing: ["tasks_open"] } })]);
    await show(waitsFor(1));
    stored = waitsFor(2);
    await happens("task", "t1");
    await pass(1_000);
    expect(rows()[0]).toHaveTextContent("1 of 3 tasks is not finished");
  });

  it.each([["another task", "task"], ["the idea", "idea"]])("a task's page shows what %s changed", async (_, type) => {
    const state = (value: PrState): Data => ({ repositories: [repository("acme/web", [record(1)])], review: { pullRequests: [review(value)] } });
    await show(state("ready"), { type: "task" });
    stored = state("not_finished");
    await happens(type, "other");
    await pass(1_000);
    expect(rows()[0]).toHaveTextContent("Not finished");
  });

  it("many changes give one read, and its own event isn't read twice", async () => {
    await show(ideaData([review("ready")]));
    const reads = () => mocks.fetch.mock.calls.filter(([, init]) => init?.method !== "POST").length;
    const before = reads();
    for (const task of ["t1", "t2", "t3"]) await happens("task", task);
    await pass(1_000);
    expect(reads()).toBe(before + 1);
    await happens("idea", "x1");
    await pass(5_000);
    expect(reads()).toBe(before + 1);
  });
});

it.each(LOCALES)("has every text in %s", async (locale, messages) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const states = Object.keys(en.branches.review.state) as PrState[];
  const all = { tasks: { finished: 1, total: 3 }, missing: ["tasks_open", "pull_request", "final_review", "new_commits"], missingPullRequests: [{ repository: "acme/api", closed: false }, { repository: "acme/kit", closed: true }] } satisfies Over["group"];
  const pullRequests = [
    ...states.map((state, index) => review(state, { ...passed, size: { lines: 12_480, files: 163, tooLarge: true }, group: all }, index + 1)),
    review("draft", { ...passed, reviewedBy: null, group: { canLeaveDraft: true } }, states.length + 1),
    review("in_review", { source: "report" }, states.length + 2),
  ];
  const repositories = [repository("acme/web", pullRequests.map((_, index) => record(index + 1)))];
  const [{ repositories: shown }] = oneSection(repositories);
  await show(ideaData(pullRequests, { needsAssignee: true, sections: [{ taskSet: null, other: true, repositories: shown }] }, repositories), { locale: [locale, messages] });
  const text = document.body.textContent!;
  const texts = messages.branches.review;
  for (const state of states) expect(text).toContain(texts.state[state]);
  for (const key of ["missingDraft", "missingOpen", "finalReviewMissing", "newCommits", "nothingMissing", "nobodyAssigned"] as const) expect(text).toContain(texts[key]);
  for (const key of ["noPullRequest", "onlyClosed"] as const) expect(text).toContain(texts[key].replace("{repository}", key === "onlyClosed" ? "acme/kit" : "acme/api"));
  for (const key of ["waitingForHost", "approvalNotSeen"] as const) expect(text).toContain(texts[key].replaceAll("{host}", "GitHub"));
  expect(text).toContain(messages.branches.otherPullRequests);
  expect(text).toContain(date(locale));
  for (const part of ["Homer", "a1b2c3d", "12,480", "163", "10,000", "150"]) expect(text).toContain(part);
  expect(text).not.toMatch(/branches\.|[{}]|<time>/);
  // The keys are the same in every language, so none falls back to another one.
  expect(Object.keys(texts).sort()).toEqual(Object.keys(en.branches.review).sort());
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});
