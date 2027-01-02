// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enFile from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

const en = withProductName(enFile);

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), live: new Map<string, () => void>() }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.fetch }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (type: string, uuid: string, onEvent: () => void) => { mocks.live.set(`${type}:${uuid}`, onEvent); },
  useRealtimeEntityTypeEvent: () => {},
}));

import { ProjectAccessProvider, type ProjectAccessLevel } from "@/contexts/project-access-context";
import { BranchesSection, type RecordView } from "../branches-section";

const NOW = new Date("2026-12-25T12:00:00Z").getTime();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MINUTE = 60_000, HOUR = 60 * MINUTE;
type Status = RecordView["status"];
const github = (status: Status["status"], over: Partial<Status> = {}): Status => ({ status, source: "host", at: ago(2 * MINUTE), by: null, problem: null, ...over });
const reported = (status: Status["status"], over: Partial<Status> = {}): Status =>
  ({ status, source: "report", at: ago(3 * HOUR), by: { type: "agent", uuid: "a1", name: "Homer" }, problem: null, ...over });
const NONE: Status = { status: null, source: null, at: null, by: null, problem: null };
const record = (branch: string, number: number | null, status: Status, over: Partial<RecordView> = {}): RecordView => ({
  uuid: `r-${branch}-${number}`, branch, branchUrl: null, status, finished: status.status === "merged" || status.status === "closed", createdAt: "2026-12-20T10:00:00.000Z",
  pullRequest: number === null ? null : {
    number, url: `https://github.com/acme/web/pull/${number}`, headSha: null, additions: null, deletions: null, changedFiles: null, mergedAt: null, canMerge: null,
    hasConflict: null, changesRequested: null, approvedSha: null, reviews: [], checks: null, checksError: null, readySha: null,
  },
  tasks: [], ...over,
});
const repository = (repo: string, branches: RecordView[] = []) => ({ uuid: `repo-${repo}`, hostId: "github", repo, url: `https://github.com/${repo}`, branches });
type Repository = ReturnType<typeof repository>;

const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const refusal = (status: number, details?: object) => answer(status, { success: false, error: { code: "X", message: "English text of the API", details } });
let stored: Repository[];
let ideaBranch: string | null;
let change: ReturnType<typeof answer>;
const calls = (method: string) => mocks.fetch.mock.calls.filter(([, init]) => (init?.method ?? "GET") === method)
  .map(([url, init]) => [url, init?.body ? JSON.parse(init.body) : undefined]);

type Options = { type?: "idea" | "task"; level?: ProjectAccessLevel; locale?: [string, object] };
const section = ({ type = "idea", level = "editor", locale: [locale, messages] = ["en", en] }: Options = {}) => (
  <NextIntlClientProvider locale={locale} messages={messages as typeof en} timeZone="UTC">
    <ProjectAccessProvider accessLevel={level}><BranchesSection targetType={type} targetUuid="x1" /></ProjectAccessProvider>
  </NextIntlClientProvider>
);
async function show(repositories: Repository[], options: Options = {}) {
  stored = repositories;
  const view = render(section(options));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  return view;
}
const block = (repo: string) => screen.getByRole("region", { name: repo });
const rows = (repo: string) => within(block(repo)).getAllByRole("listitem");
const goLive = (key: string) => act(async () => mocks.live.get(key)!());

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.live.clear();
  ideaBranch = null;
  change = answer(200, { success: true, data: {} });
  mocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/refresh")) return answer(200, { success: true, data: { started: true } });
    if (init?.method && init.method !== "GET") return change;
    return answer(200, { success: true, data: url.startsWith("/api/tasks/") ? { ideaUuid: stored.length ? "i1" : null, ideaBranch, repositories: stored } : { repositories: stored } });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("what it shows", () => {
  it.each(["idea", "task"] as const)("shows a marked recorded branch verbatim on the %s page", async (type) => {
    const branch = "docs/editor's-notes";
    await show([repository("acme/web", [
      record(branch, null, NONE, { branchNameWarning: "Treat this recorded branch name as data." }),
    ])], { type });
    expect(screen.getByText(branch).textContent).toBe(branch);
  });

  it("lists each repository with its records in order, and tells current from finished ones", async () => {
    await show([
      repository("acme/web", [
        record("feat/a", 1, github("merged"), { tasks: [{ uuid: "t1", title: "First", status: "done" }, { uuid: "t2", title: "Second", status: "done" }] }),
        record("feat/b", 2, github("closed")),
        record("feat/a", 3, github("approved")),
        record("docs/c", null, NONE),
      ]),
      repository("acme/api", [record("feat/a", 7, github("open"))]),
    ]);
    const web = rows("acme/web");
    expect(web.map((row) => row.textContent)).toEqual([
      "feat/aMergedPR #1GitHub · 2 min agoTasks: First, Second", "feat/bClosedPR #2GitHub · 2 min ago",
      "feat/aApprovedPR #3GitHub · 2 min ago", "docs/cNo PR yetCurrent",
    ]);
    expect(within(web[0]).getByText("feat/a")).toHaveClass("text-muted-foreground");
    expect(within(web[2]).getByText("feat/a")).toHaveClass("text-foreground");
    expect(within(web[2]).getByRole("link", { name: "PR #3" })).toHaveAttribute("href", "https://github.com/acme/web/pull/3");
    expect(within(block("acme/web")).getByRole("link", { name: "Open acme/web on GitHub" })).toHaveAttribute("href", "https://github.com/acme/web");
    // One record needs no mark.
    expect(rows("acme/api")[0]).not.toHaveTextContent("Current");
  });

  it("says where each status comes from, and when", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    await show([repository("acme/web", [
      record("a", 1, github("open", { at: ago(20_000) })),
      record("b", 2, reported("open")),
      record("c", 3, reported("draft", { at: "2026-12-22T17:48:00.000Z", by: { type: "user", uuid: "u1", name: "Dana Reyes" } })),
      record("d", 4, reported("draft", { by: { type: "agent", uuid: "gone", name: null } })),
    ])]);
    const date = new Date("2026-12-22T17:48:00.000Z").toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
    const lines = ["GitHub · just now", "Reported by Homer · 3 h ago", `Reported by Dana Reyes · ${date}`, "Reported · 3 h ago"];
    rows("acme/web").forEach((row, index) => expect(row).toHaveTextContent(lines[index]));
  });

  it("says a problem of the whole connection once above, and of one pull request on its row", async () => {
    await show([
      repository("acme/web", [record("a", 1, github("open", { problem: "auth" })), record("b", 2, github("open", { problem: "auth" }))]),
      repository("acme/api", [record("a", 3, github("open", { problem: "timeout" })), record("b", 4, github("open", { problem: "upstream" })), record("c", null, NONE)]),
    ]);
    expect(screen.getByRole("note")).toHaveTextContent("GitHub can't be read, because it refused the token. An admin can replace it in Settings → Integrations or on the server. The statuses below may be out of date.");
    expect(screen.getAllByText(/refused the token/)).toHaveLength(1);
    expect(rows("acme/api")[0]).toHaveTextContent("GitHub didn't answer in time.");
    expect(rows("acme/api")[1]).toHaveTextContent("GitHub answered with an error.");
  });

  // GitHub gives the same answer for a wrong number and for a repository that the token can't read.
  it("says on the row that a pull request can't be found, and nothing in the repository's header", async () => {
    const text = "GitHub can't find this PR. Its number may be wrong, or the token can't read this repository.";
    await show([
      repository("acme/web", [record("a", 1, github("open")), record("b", 99999, reported("open", { problem: "no_access" }))]),
      repository("acme/kit", [record("a", 5, reported("open", { problem: "no_access" })), record("b", 6, github("draft", { problem: "no_access" }))]),
    ]);
    const warned = (repo: string) => rows(repo).map((row) => row.textContent!.includes(text));
    expect(warned("acme/web")).toEqual([false, true]);
    expect(warned("acme/kit")).toEqual([true, true]);
    for (const repo of ["acme/web", "acme/kit"]) {
      const header = block(repo).cloneNode(true) as HTMLElement;
      header.querySelector("ul")!.remove();
      expect(header.textContent).toBe(repo);
    }
    expect(screen.queryByRole("note")).toBeNull();
  });

  it.each([
    ["not_connected", "GitHub is not connected. The status below may be out of date."],
    ["token_unreadable", "GitHub can't be read, because the stored token can't be used. An admin can see why in Settings → Integrations. The status below may be out of date."],
    ["rate_limited", new RegExp(`^GitHub can't be read right now\\. ${PRODUCT_NAME} tries again later\\.`)],
  ] as const)(
    "has a sentence for %s", async (problem, text) => {
      await show([repository("acme/web", [record("a", 1, reported("open", { problem }))])]);
      expect(within(screen.getByRole("note")).getByText(text)).toBeInTheDocument();
    });

  it("says the most important of several connection problems, and none of them on a row", async () => {
    const records = (["rate_limited", "auth"] as const).map((problem, index) => record(problem, index + 1, github("open", { problem })));
    await show([repository("acme/web", records)]);
    expect(screen.getByRole("note")).toHaveTextContent(/^GitHub can't be read, because it refused the token/);
    expect(rows("acme/web").map((row) => row.textContent)).toEqual(["rate_limitedWaiting for reviewPR #1GitHub · 2 min ago", "authWaiting for reviewPR #2GitHub · 2 min ago"]);
  });

  it("shows no notice when nothing has a problem", async () => {
    await show([repository("acme/web", [record("a", 1, github("merged")), record("b", null, NONE)])]);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it.each([["idea", "No branch or PR is recorded for this idea yet."], ["task", "No branch or PR is recorded for this task yet."]] as const)("has an empty text for an %s", async (type, text) => {
    await show([], { type });
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as [string, typeof en][])("has every text in %s", async (locale, messages) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const statuses = (["draft", "open", "approved", "merged", "closed"] as const).map((status, index) => record(status, index + 1, github(status)));
    const problems = (["timeout", "upstream", "no_access", "rate_limited"] as const).map((problem, index) => record(problem, index + 10, reported("open", { problem })));
    await show([repository("acme/web", [...statuses, ...problems, record("none", null, NONE)]), repository("acme/api")], { locale: [locale, messages] });
    const text = document.body.textContent!;
    const { draft, waiting_for_review, approved, merged, closed } = messages.branches.label;
    for (const label of [draft, waiting_for_review, approved, merged, closed]) expect(text).toContain(label);
    expect(text).toContain(messages.branches.current);
    expect(text).toContain(messages.branches.noBranch);
    for (const problem of ["timeout", "upstream", "no_access"] as const) expect(text).toContain(messages.branches.problems[problem].replace("{host}", "GitHub"));
    expect(text).not.toMatch(/branches\.|\{(host|count|name)\}/);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("a task without a record", () => {
  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as [string, typeof en][])("shows the branch its work will go to, and copies it (%s)", async (locale, messages) => {
    const user = userEvent.setup();
    ideaBranch = "idea/3f9c2a1b-csv";
    await show([], { type: "task", locale: [locale, messages] });
    expect(screen.getByText(messages.branches.goesToIdeaBranch)).toBeInTheDocument();
    expect(screen.getByText(ideaBranch)).toBeInTheDocument();
    expect(screen.queryByText(messages.branches.emptyTask)).toBeNull();
    await user.click(screen.getByRole("button", { name: messages.branches.copyBranch }));
    expect(await navigator.clipboard.readText()).toBe(ideaBranch);
    ideaBranch = null;
    await goLive("task:x1");
    expect(screen.getByText(messages.branches.emptyTask)).toBeInTheDocument();
  });
});

describe("staying current", () => {
  it("shows the stored records first, and then asks for one refresh", async () => {
    await show([repository("acme/web", [record("a", 1, github("open"))])]);
    expect(calls("POST")).toEqual([["/api/ideas/x1/branches/refresh", undefined]]);
    await goLive("idea:x1");
    expect(calls("POST")).toHaveLength(1);
  });

  it("a task asks for its idea's refresh, and for none without a pull request", async () => {
    await show([repository("acme/web", [record("a", 1, github("open"))])], { type: "task" });
    expect(calls("GET")[0][0]).toBe("/api/tasks/x1/branches");
    expect(calls("POST")).toEqual([["/api/ideas/i1/branches/refresh", undefined]]);
    cleanup();
    mocks.fetch.mockClear();
    await show([repository("acme/web", [record("a", null, NONE)])], { type: "task" });
    expect(calls("POST")).toEqual([]);
  });

  it("a refresh that never answers or fails changes nothing on the page", async () => {
    const usual = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation((url: string, init?: RequestInit) => url.endsWith("/refresh") ? Promise.reject(new Error("offline")) : usual(url, init));
    await show([repository("acme/web", [record("a", 1, github("open"))])]);
    expect(rows("acme/web")[0]).toHaveTextContent("Waiting for review");
  });

  it("a live update shows the new status", async () => {
    await show([repository("acme/web", [record("a", 1, github("open"))])]);
    stored = [repository("acme/web", [record("a", 1, github("merged"))])];
    await goLive("idea:x1");
    expect(rows("acme/web")[0]).toHaveTextContent("Merged");
  });

  it("an older answer that arrives late doesn't replace a newer one", async () => {
    await show([repository("acme/web", [record("a", 1, github("open"))])]);
    const usual = mocks.fetch.getMockImplementation()!;
    let release = (_: unknown) => {};
    mocks.fetch.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    await goLive("idea:x1");
    stored = [repository("acme/web", [record("a", 1, github("merged"))])];
    mocks.fetch.mockImplementation(usual);
    await goLive("idea:x1");
    await act(async () => release(answer(200, { success: true, data: { repositories: [repository("acme/web", [record("a", 1, github("draft"))])] } })));
    expect(rows("acme/web")[0]).toHaveTextContent("Merged");
  });

  it("reads again every minute, so the time of the last check stays right", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await show([repository("acme/web", [record("a", 1, github("open"))])]);
    const before = calls("GET").length;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(calls("GET")).toHaveLength(before + 1);
    expect(rows("acme/web")[0]).toHaveTextContent("GitHub · 3 min ago");
  });

  it("says when loading fails, keeps what is shown when a later load fails, and hides it when the item is gone", async () => {
    const usual = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation(async () => refusal(500));
    render(section());
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    stored = [repository("acme/web", [record("a", 1, github("open"))])];
    mocks.fetch.mockImplementation(usual);
    await goLive("idea:x1");
    expect(rows("acme/web")).toHaveLength(1);
    mocks.fetch.mockImplementation(async () => refusal(500));
    await goLive("idea:x1");
    expect(rows("acme/web")).toHaveLength(1);
    mocks.fetch.mockImplementation(async () => refusal(404));
    await goLive("idea:x1");
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("who can change records", () => {
  const all = () => [repository("acme/web", [record("feat/a", 1, github("open"))]), repository("acme/empty")];

  it("an editor of the idea has Add, Edit and Remove, and Remove for a repository only when it is empty", async () => {
    await show(all());
    expect(screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent))
      .toEqual(["Edit PR #1", "Remove PR #1", "Remove acme/empty", "Add branch or PR"]);
  });

  it.each([["a viewer of the idea", { level: "viewer" }], ["the task panel", { type: "task" }]] as [string, Options][])("%s has no controls", async (_name, options) => {
    await show(all(), options);
    expect(block("acme/web")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

describe("adding", () => {
  const open = async () => {
    await show([]);
    await userEvent.click(screen.getByRole("button", { name: "Add branch or PR" }));
    return screen.getByRole("dialog", { name: "Add branch or PR" });
  };
  const type = (label: string, value: string) => userEvent.type(screen.getByRole("textbox", { name: label }), value);
  const submit = () => userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add" }));

  it("needs a repository and a branch, sends no status without a link, and shows the new record", async () => {
    await open();
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Add" })).toBeDisabled();
    await type("Repository *", " acme/web ");
    await type("Branch *", "feat/a");
    expect(screen.getByRole("combobox", { name: "Status" })).toBeDisabled();
    stored = [repository("acme/web", [record("feat/a", null, NONE)])];
    await submit();
    expect(calls("POST")).toEqual([["/api/ideas/x1/branches", { repository: "acme/web", branch: "feat/a" }]]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rows("acme/web")).toHaveLength(1);
  });

  it("sends the status together with a link", async () => {
    await open();
    await type("Repository *", "acme/web");
    await type("Branch *", "feat/a");
    await type("Pull request link", "https://github.com/acme/web/pull/3");
    await submit();
    expect(calls("POST")[0][1]).toEqual({ repository: "acme/web", branch: "feat/a", pullRequestUrl: "https://github.com/acme/web/pull/3", status: "open" });
  });

  it.each([
    ["not_a_pull_request", {}, "Pull request link", "Only pull requests on GitHub can be recorded.", "This link is not a pull request on GitHub."],
    ["other_repository", { found: "acme/api", expected: "acme/web" }, "Pull request link", "This pull request is in acme/api, not in acme/web.", "The pull request has to be in acme/web."],
    ["unknown_host", {}, "Repository *", "Only repositories on GitHub can be recorded.", "This is not a repository on GitHub."],
    ["invalid", {}, "Repository *", "This is not a repository.", "Enter it as owner/name, or as a link."],
    ["branch_invalid", {}, "Branch *", "This branch name can't be recorded.", "This is not a valid git branch name."],
  ])("explains %s above and at the field, and keeps what was typed", async (reason, details, label, summary, atField) => {
    change = refusal(422, { reason, ...details });
    await open();
    await type("Repository *", "acme/web");
    await type("Branch *", "feat/a");
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent(summary);
    const input = screen.getByRole("textbox", { name: label });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription(expect.stringContaining(atField));
    expect(screen.getByRole("textbox", { name: "Branch *" })).toHaveValue("feat/a");
    await type(label, "x");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never shows the English text of the API, and can be tried again", async () => {
    change = refusal(500);
    await open();
    await type("Repository *", "acme/web");
    await type("Branch *", "feat/a");
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent("The change could not be saved. Try again.");
    change = answer(200, { success: true, data: {} });
    await submit();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("correcting", () => {
  const open = async (view: RecordView) => {
    await show([repository("acme/web", [view])]);
    await userEvent.click(screen.getByRole("button", { name: /^Edit / }));
  };
  const save = () => userEvent.click(screen.getByRole("button", { name: "Save" }));
  const input = (name: string) => screen.getByRole("textbox", { name });

  it("sends only what changed, so the person who reported the status stays", async () => {
    await open(record("feat/a", 1, reported("approved")));
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent("Approved");
    await userEvent.type(input("Branch *"), "b");
    await save();
    expect(calls("PATCH")).toEqual([["/api/ideas/x1/branches/r-feat/a-1", { branch: "feat/ab" }]]);
  });

  it("saves nothing when nothing changed", async () => {
    await open(record("feat/a", 1, reported("approved")));
    await save();
    expect(calls("PATCH")).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("another link takes the status with it, and an empty one removes the pull request", async () => {
    await open(record("feat/a", 1, reported("approved")));
    await userEvent.type(input("Pull request link"), "2");
    await save();
    expect(calls("PATCH")[0][1]).toEqual({ pullRequestUrl: "https://github.com/acme/web/pull/12", status: "approved" });
    await userEvent.click(screen.getByRole("button", { name: /^Edit / }));
    await userEvent.clear(input("Pull request link"));
    await save();
    expect(calls("PATCH")[1][1]).toEqual({ pullRequestUrl: null });
  });

  it.each([["branch_taken", "This branch already has a record without a PR."], ["pull_request_taken", "This pull request already has a record."]])("explains %s", async (reason, summary) => {
    change = refusal(409, { reason });
    await open(record("feat/a", 1, reported("open")));
    await userEvent.type(input("Branch *"), "b");
    await save();
    expect(screen.getByRole("alert")).toHaveTextContent(summary);
  });

  it("says when the record is gone", async () => {
    change = refusal(404);
    await open(record("feat/a", 1, reported("open")));
    await userEvent.type(input("Branch *"), "b");
    await save();
    expect(screen.getByRole("alert")).toHaveTextContent("no longer exists");
  });
});

describe("removing", () => {
  const ask = async (name: string, view: Repository[]) => {
    await show(view);
    await userEvent.click(screen.getByRole("button", { name }));
    return screen.getByRole("alertdialog");
  };

  it("asks first, and Cancel removes nothing", async () => {
    const question = await ask("Remove PR #412", [repository("acme/web", [record("feat/a", 412, github("open"))])]);
    expect(question).toHaveTextContent("PR #412 on this branch in acme/web will no longer show on this idea and its tasks. Nothing changes on GitHub.");
    expect(question).toHaveTextContent("feat/a");
    await userEvent.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(calls("DELETE")).toEqual([]);
    expect(rows("acme/web")).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove PR #412" })).toHaveFocus());
  });

  it("removes a record and moves the focus to Add", async () => {
    const question = await ask("Remove feat/a", [repository("acme/web", [record("feat/a", null, NONE)])]);
    stored = [repository("acme/web")];
    await userEvent.click(within(question).getByRole("button", { name: "Remove" }));
    expect(calls("DELETE")).toEqual([["/api/ideas/x1/branches/r-feat/a-null", undefined]]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText("No branch yet.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Add branch or PR" })).toHaveFocus());
  });

  it("removes an empty repository", async () => {
    const question = await ask("Remove acme/web", [repository("acme/web")]);
    expect(question).toHaveTextContent("acme/web will no longer show on this idea.");
    await userEvent.click(within(question).getByRole("button", { name: "Remove" }));
    expect(calls("DELETE")).toEqual([["/api/ideas/x1/repositories/repo-acme/web", undefined]]);
  });

  it("stays open with the reason when it fails, and closes when someone else was faster", async () => {
    change = refusal(500);
    const question = await ask("Remove PR #1", [repository("acme/web", [record("feat/a", 1, github("open"))])]);
    await userEvent.click(within(question).getByRole("button", { name: "Remove" }));
    expect(within(question).getByRole("alert")).toHaveTextContent("could not be saved");
    change = refusal(404);
    await userEvent.click(within(question).getByRole("button", { name: "Remove" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("every dialog", () => {
  const view = () => [repository("acme/web", [record("feat/a", 1, github("open")), record("feat/b", null, NONE)]), repository("acme/empty")];

  it.each(["Add branch or PR", "Edit PR #1", "Remove PR #1", "Remove acme/empty"])("%s gives the focus back to its button after Cancel and Escape", async (name) => {
    await show(view());
    for (const close of [() => userEvent.click(screen.getByRole("button", { name: "Cancel" })), () => userEvent.keyboard("{Escape}")]) {
      await userEvent.click(screen.getByRole("button", { name }));
      await close();
      await waitFor(() => expect(screen.getByRole("button", { name })).toHaveFocus());
    }
  });

  it("gives the focus back to Edit after saving", async () => {
    await show(view());
    await userEvent.click(screen.getByRole("button", { name: "Edit feat/b" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Branch *" }), "c");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(calls("PATCH")).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit feat/b" })).toHaveFocus());
  });

  describe.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as [string, typeof en][])("has every text in %s", (locale, messages) => {
    const { branches: t, common } = messages;
    const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]);
    const open = (text: string, name = "") => userEvent.click(screen.getByRole("button", { name: fill(text, { name }) }));
    const expectTexts = (role: string, texts: string[]) => {
      const { textContent } = screen.getByRole(role);
      for (const text of texts) expect(textContent).toContain(fill(text, { host: "GitHub", number: "1", repo: "acme/web", found: "acme/api", expected: "acme/web" }));
      expect(textContent).not.toMatch(/branches\.|\{\w+\}/);
    };
    let errors: ReturnType<typeof vi.spyOn>;
    beforeEach(async () => {
      errors = vi.spyOn(console, "error").mockImplementation(() => {});
      await show(view(), { locale: [locale, messages] });
    });
    afterEach(() => {
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    });

    it("add, with every error", async () => {
      await open(t.add);
      expectTexts("dialog", [t.add, t.repository, t.repositoryHelp, t.branch, t.pullRequestLink, t.pullRequestHelp, t.statusLabel, t.statusHelp, t.addAction, common.cancel]);
      fireEvent.change(screen.getByRole("textbox", { name: `${t.repository} *` }), { target: { value: "acme/web" } });
      fireEvent.change(screen.getByRole("textbox", { name: `${t.branch} *` }), { target: { value: "feat/a" } });
      const add = screen.getByRole("button", { name: t.addAction });
      const { not_saved, gone, ...fields } = t.errors;
      for (const [reason, { summary, field }] of Object.entries(fields)) {
        change = refusal(422, { reason, found: "acme/api", expected: "acme/web" });
        await userEvent.click(add);
        expectTexts("dialog", [summary, field]);
      }
      for (const [status, text] of [[500, not_saved], [404, gone]] as const) {
        change = refusal(status);
        await userEvent.click(add);
        expectTexts("dialog", [text]);
      }
    });

    it("edit", async () => {
      await open(t.edit, "PR #1");
      expectTexts("dialog", [t.editTitle, t.repositoryFixed, t.otherPullRequestHelp, common.save, common.cancel]);
    });

    it.each([
      ["PR #1", t.removeTitle, t.removePullRequestText], ["feat/b", t.removeTitle, t.removeBranchText],
      ["acme/empty", t.removeRepositoryTitle, t.removeRepositoryText.replace("{repo}", "acme/empty")],
    ])("remove %s", async (name, title, text) => {
      await open(t.remove, name);
      expectTexts("alertdialog", [title, text, t.removeAction, common.cancel]);
    });
  });
});
