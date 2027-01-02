// @vitest-environment jsdom
// The label of a pull request, the lines below it, and who is woken: the same on an idea and on its tasks.
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enFile from "../../../../messages/en.json";
import jaFile from "../../../../messages/ja.json";
import koFile from "../../../../messages/ko.json";
import zhFile from "../../../../messages/zh.json";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

// The messages name the product with a marker; the app fills it in when it loads them.
const [en, ja, ko, zh] = [enFile, jaFile, koFile, zhFile].map((file) => withProductName(file)) as [typeof enFile, typeof jaFile, typeof koFile, typeof zhFile];

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.fetch }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("@/contexts/project-access-context", () => ({ useProjectAccessLevel: () => "viewer", useCanEditProject: () => false }));
import { BranchesSection, type RecordView } from "../branches-section";

type Facts = NonNullable<RecordView["pullRequest"]>;
const LOCALES = [["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as [string, typeof en][];
const HEAD = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d", OLDER = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c";
const PR = (number: number) => `https://github.com/acme/web/pull/${number}`;
const check = (name: string, url: string | null = `https://ci.example/${name}`) => ({ name, url });
const record = (number: number, status: RecordView["status"]["status"], over: Partial<Facts> = {}, problem: RecordView["status"]["problem"] = null): RecordView => ({
  uuid: `r${number}`, branch: `feat/${number}`, branchUrl: null, finished: status === "merged" || status === "closed", createdAt: "2026-12-20T10:00:00.000Z",
  status: { status, source: "host", at: new Date().toISOString(), by: null, problem },
  pullRequest: {
    number, url: PR(number), headSha: HEAD, additions: null, deletions: null, changedFiles: null, mergedAt: null, canMerge: true, hasConflict: false,
    changesRequested: false, approvedSha: null, reviews: [], checks: { state: "passed", failed: [] }, checksError: null, readySha: null, ...over,
  },
});
const request = { author: "mona-lee", state: "changes_requested", url: `${PR(2)}#review`, submittedAt: "2026-12-31T10:00:00.000Z", hasComments: true };
/** One of each label, with every line on one of them. */
const ALL = [
  record(1, "draft", { changesRequested: true, reviews: [request], checks: { state: "running", failed: [] } }),
  record(2, "open", { changesRequested: true, reviews: [request], checks: { state: "failed", failed: ["build", "test", "lint", "docs", "e2e"].map((name) => check(name)) } }),
  record(3, "approved", { approvedSha: OLDER, hasConflict: true, checks: null, checksError: "no_permission" }),
  record(4, "approved", { approvedSha: HEAD, canMerge: false }),
  record(5, "approved", { approvedSha: HEAD }),
  record(6, "merged"), record(7, "closed"),
];

async function show(type: "idea" | "task", branches: RecordView[], [locale, messages]: [string, typeof en] = ["en", en]) {
  const repositories = [{ uuid: "web", hostId: "github", repo: "acme/web", url: "https://github.com/acme/web", branches }];
  mocks.fetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { ideaUuid: "i1", ideaBranch: null, repositories, review: null } }) }));
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  render(
    <NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages}><BranchesSection targetType={type} targetUuid="x1" /></NextIntlClientProvider>,
  );
  await act(async () => {});
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
  return screen.queryAllByRole("listitem");
}

beforeEach(() => mocks.fetch.mockReset());
afterEach(cleanup);

describe("the label and its lines", () => {
  it("are the same on the idea and on its task", async () => {
    const onIdea = (await show("idea", ALL)).map((row) => row.textContent);
    cleanup();
    expect((await show("task", ALL)).map((row) => row.textContent)).toEqual(onIdea);
    expect(onIdea).toEqual([
      expect.stringMatching(/Draft.*PR #1.*Changes requested by mona-lee\. Open the review.*Checks are still running\./),
      expect.stringMatching(/Changes requested.*PR #2.*5 checks failed: build, test, lint, \+2 more/),
      expect.stringMatching(new RegExp(`Waiting for review.*PR #3.*${PRODUCT_NAME} can't read the checks of this repository\\..*Conflict with the base branch\\..*Approved at 9f8e7d6\\. Newer commits aren't approved yet\\.`)),
      expect.stringMatching(/Approved.*PR #4.*Waiting for GitHub to allow the merge\./),
      expect.stringMatching(/Ready to merge.*PR #5/), expect.stringMatching(/Merged.*PR #6/), expect.stringMatching(/Closed.*PR #7/),
    ]);
    // Its label says this already.
    expect(onIdea[1]).not.toContain("Changes requested by");
  });

  it("link the review, the first three checks, and the pull request for the others", async () => {
    const rows = await show("idea", ALL);
    const href = (row: HTMLElement, name: string) => within(row).getByRole("link", { name }).getAttribute("href");
    expect(href(rows[0], "Open the review")).toBe(request.url);
    expect(["build", "test", "lint", "+2 more"].map((name) => href(rows[1], name))).toEqual(["https://ci.example/build", "https://ci.example/test", "https://ci.example/lint", PR(2)]);
    for (const link of within(rows[1]).getAllByRole("link", { name: /build|more/ })) {
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
      expect(link).toHaveClass("max-sm:min-h-11");
    }
  });

  it("show a check without a link as text", async () => {
    const [row] = await show("idea", [record(1, "open", { checks: { state: "failed", failed: [check("legacy/ci", null)] } })]);
    expect(row).toHaveTextContent("1 check failed: legacy/ci");
    expect(within(row).queryByRole("link", { name: "legacy/ci" })).toBeNull();
  });

  it("only a pull request that is ready to merge is green", async () => {
    const rows = await show("idea", ALL);
    const green = rows.map((row) => row.querySelector("[data-slot=badge]")!.className.includes("bg-success-surface"));
    expect(green).toEqual([false, false, false, false, true, false, false]);
  });

  it.each(LOCALES)("have every text in %s", async (locale, messages) => {
    const text = (await show("idea", ALL, [locale, messages])).map((row) => row.textContent).join("\n");
    const { label, lines } = messages.branches;
    for (const one of Object.values(label)) expect(text).toContain(one);
    for (const one of [lines.changesRequestedBy.replace("{name}", "mona-lee"), lines.openReview, lines.more.replace("{count}", "2"), lines.checksRunning,
      lines.checksUnreadable, lines.conflict, lines.olderApproval.replace("{commit}", "9f8e7d6")]) expect(text).toContain(one);
    expect(text).not.toMatch(/branches\.|[{}]/);
  });
});

describe("who is woken", () => {
  const watch = (over: object) => ({ watch: { active: false, wakes: [], ...over } }) as Partial<Facts>;

  it("is said on a pull request that is watched", async () => {
    const rows = await show("task", [record(1, "open", watch({ active: true, wakes: ["Ada", "Grace"] })), record(2, "open", watch({ active: true }))]);
    expect(rows[0]).toHaveTextContent(`${PRODUCT_NAME} watches this PR. It wakes Ada and Grace when the PR needs work.`);
    expect(rows[1]).toHaveTextContent("No agent is assigned, so it tells the idea's person when the PR needs work.");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it.each([
    ["not_connected", "GitHub is not connected."], ["no_access", "GitHub can't find this PR, or the token can't read its repository."],
    ["token_refused", "GitHub refused the token, or the stored token can't be used."],
  ])("names the reason %s and the agent that has to check it itself", async (reason, text) => {
    await show("task", [record(1, "open", watch({ reason, wakes: ["Ada"] }))]);
    expect(screen.getByRole("note")).toHaveTextContent(`${PRODUCT_NAME} doesn't watch this PR${text} Ada isn't woken when the PR changes, and has to check it itself.`);
    cleanup();
    await show("task", [record(1, "open", watch({ reason }))]);
    expect(screen.getByRole("note")).toHaveTextContent(`${text} Nobody is told when the PR changes.`);
  });

  it("is left out before the first read, and once the pull request is finished", async () => {
    await show("task", [record(1, "open", watch({ reason: "not_read_yet" })), record(2, "merged", watch({ active: true, wakes: ["Ada"] })), record(3, "closed", watch({ reason: "not_connected" }))]);
    expect(screen.queryByText(/watch/)).toBeNull();
  });

  it.each(LOCALES)("has every text in %s", async (locale, messages) => {
    const reasons = ["not_connected", "no_access", "token_refused"];
    await show("task", [record(1, "open", watch({ active: true, wakes: ["Ada"] })), record(2, "open", watch({ active: true })),
      ...reasons.map((reason, index) => record(index + 3, "open", watch({ reason, wakes: index ? ["Ada", "Grace"].slice(0, index) : [] })))], [locale, messages]);
    const text = document.body.textContent!;
    const { active, activeForPerson, title, reason, nobodyTold } = messages.branches.watch;
    for (const one of [active.replace("{names}", "Ada"), activeForPerson, title, nobodyTold, ...Object.values(reason).map((each) => each.replace("{host}", "GitHub"))]) {
      expect(text).toContain(one);
    }
    expect(text).not.toMatch(/branches\.|[{}]/);
  });
});

it("a task says a problem of the whole connection in the repository's card, and an idea above the cards", async () => {
  const text = "GitHub is not connected. The status below may be out of date.";
  await show("task", [record(1, "open", {}, "not_connected")]);
  expect(within(screen.getByRole("region", { name: "acme/web" })).getByText(text)).toBeInTheDocument();
  expect(screen.getAllByText(text)).toHaveLength(1);
  cleanup();
  await show("idea", [record(1, "open", {}, "not_connected")]);
  expect(within(screen.getByRole("region", { name: "acme/web" })).queryByText(text)).toBeNull();
  expect(screen.getByText(text)).toBeInTheDocument();
});
