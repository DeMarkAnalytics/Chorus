// @vitest-environment jsdom
// Stopped-agent rows of the Pending list: Wake, "Wake at reset", "Cancel wake" and Dismiss, the
// states of a wake, the agent's error text, the messages with "Undo", and a changed item.

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import type { PendingItem, PendingWake } from "@/services/pending-actions.service";

const actions = vi.hoisted(() => ({
  approveProposalFromPending: vi.fn(),
  rejectProposalFromPending: vi.fn(),
  verifyTaskFromPending: vi.fn(),
  reopenTaskFromPending: vi.fn(),
  getProposalScopeAction: vi.fn(),
  getTaskAcceptanceScopeAction: vi.fn(),
  wakeFromPending: vi.fn(),
  cancelWakeFromPending: vi.fn(),
  dismissFromPending: vi.fn(),
  undoDismissFromPending: vi.fn(),
}));
vi.mock("../actions", () => actions);
vi.mock("../approval-request-actions", () => ({ answerApprovalRequestAction: vi.fn(), getApprovalRequestsAction: vi.fn() }));
const pendingCount = vi.hoisted(() => ({ refresh: vi.fn(), generation: 0 }));
vi.mock("@/contexts/pending-count-context", async () => {
  const { refreshAfterOpen } = await import("./open-read");
  const refresh = refreshAfterOpen(() => pendingCount.refresh());
  return { usePendingCount: () => ({ count: 0, generation: pendingCount.generation, refresh }) };
});
vi.mock("@/components/collapsible-markdown", () => ({ CollapsibleMarkdown: () => null }));
const presence = vi.hoisted(() => ({ openChatForAgent: vi.fn() }));
vi.mock("@/contexts/agent-presence-context", () => ({ useAgentPresenceOptional: () => presence }));

const mockAuthFetch = vi.hoisted(() => vi.fn());
// The read on open is answered by `opens` (see open-read.ts). `mockAuthFetch` gets the reloads after it.
vi.mock("@/lib/auth-client", async () => {
  const { authFetchAfterOpen } = await import("./open-read");
  return { authFetch: authFetchAfterOpen(mockAuthFetch) };
});

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { PendingList } from "../pending-list";
import { forgetOpenRead, opens } from "./open-read";

const NOW = new Date("2026-12-25T12:00:00.000Z").getTime();
const RESET = "2026-12-26T03:00:00.000Z";
/** The server sends the wake 2 minutes after the reset. */
const WAKE_AT = "2026-12-26T03:02:00.000Z";
const VERSION = "2026-12-25T09:00:00.000Z";
const NO_WAKE: PendingWake = { state: null, wakeAt: null, limitResetsAt: null, error: null, unavailableReason: null };

function stop(key: string, partial: Partial<PendingItem> = {}): PendingItem {
  const type = key.split(":")[0] as PendingItem["type"];
  return {
    key,
    type,
    category: "execution",
    projectUuid: "pa",
    projectName: "Storefront",
    entity: { type: "task", uuid: `e-${key}`, title: `Title ${key}`, href: `/projects/pa/tasks/${key.split(":")[1]}` },
    reason: type === "exec_interrupted" ? "pending.reason.execInterrupted" : "pending.reason.execFailedTurn",
    reasonParams: { agentName: "Atlas", interruptedReason: "crash" },
    waitingSince: new Date(NOW - 3 * 3600_000).toISOString(),
    version: VERSION,
    actor: { type: "agent", uuid: "a1", name: "Atlas" },
    evidence: [],
    impact: { stalledItems: 1 },
    actions: ["wake", "open_session", "open", "dismiss"],
    wake: NO_WAKE,
    ...partial,
  };
}

const run = stop("exec_interrupted:r1");
const turn = stop("exec_failed_turn:t1");
const atLimit = stop("exec_failed_turn:t2", { wake: { ...NO_WAKE, limitResetsAt: RESET } });
const waiting = stop("exec_interrupted:r2", { wake: { ...NO_WAKE, state: "waiting" }, actions: ["cancel_wake", "open_session", "open", "dismiss"] });
const wakeFailed = stop("exec_interrupted:r3", { wake: { ...NO_WAKE, state: "failed", error: "pending.wakeError.notStarted" } });
const blocked = stop("exec_interrupted:r4", {
  wake: { ...NO_WAKE, unavailableReason: "pending.wakeUnavailable.connectionRemoved" }, actions: ["open_session", "open", "dismiss"],
});
const readOnly = stop("exec_interrupted:r5", { actions: ["open_session", "open", "dismiss"] });
const offline: PendingItem = {
  ...stop("agent_offline:a9", { actions: ["open", "dismiss"], wake: undefined }),
  entity: { type: "agent", uuid: "a9", title: "Orion", href: "/settings" },
  reason: "pending.reason.agentOffline",
  reasonParams: { agentName: "Orion", stalledItems: 4 },
  actor: { type: "agent", uuid: "a9", name: "Orion" },
};
const proposal: PendingItem = {
  ...stop("proposal_pending:p1", { actions: ["approve_proposal", "reject_proposal", "open"], wake: undefined }),
  category: "human_wait",
  reason: "pending.reason.proposalPending",
};

function renderList(items: PendingItem[], opts: { locale?: string; messages?: object } = {}) {
  const onError = vi.fn();
  const utils = render(
    <NextIntlClientProvider locale={opts.locale ?? "en"} messages={opts.messages ?? en} onError={onError}>
      <PendingList initialItems={opens(items)} />
    </NextIntlClientProvider>,
  );
  return { ...utils, items, onError };
}

/** A notification event: the page reloads its list. The list from the server stays the same array, as a new one would be read again. */
function notify(utils: ReturnType<typeof renderList>) {
  pendingCount.generation += 1;
  utils.rerender(
    <NextIntlClientProvider locale="en" messages={en}>
      <PendingList initialItems={utils.items} />
    </NextIntlClientProvider>,
  );
}

const rows = () => screen.queryAllByTestId("pending-item");
const keys = () => rows().map((row) => row.getAttribute("data-key"));
const row = (item: PendingItem) => within(rows().find((el) => el.getAttribute("data-key") === item.key)!);
const buttons = (item: PendingItem) => row(item).getAllByRole("button").concat(row(item).queryAllByRole("link")).length;
const labels = (item: PendingItem) =>
  [...row(item).getByTestId("pending-stop-actions").querySelectorAll("button, a")].map((el) => el.textContent);
const notices = (item: PendingItem) => row(item).queryAllByTestId("pending-wake-notice").map((el) => el.getAttribute("data-kind"));
const listReply = (items: PendingItem[]) => ({ ok: true, json: async () => ({ success: true, data: { items } }) });
const announcement = () => screen.getByTestId("pending-announcement").textContent;
/** A reply that the test delivers when it wants. */
function held<T>() {
  let finish: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => { finish = resolve; });
  return { promise, finish };
}
type ToastOptions = { description?: string; duration?: number; action?: { label: string; onClick: () => void } };
const lastToast = (kind: "success" | "warning" | "error") => toast[kind].mock.calls.at(-1) as [string, ToastOptions | undefined];

beforeEach(() => {
  forgetOpenRead();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const fn of [...Object.values(actions), pendingCount.refresh, presence.openChatForAgent]) fn.mockReset();
  for (const fn of [toast.success, toast.warning, toast.error]) fn.mockClear();
  pendingCount.generation = 0;
  mockAuthFetch.mockReset();
  mockAuthFetch.mockResolvedValue(listReply([]));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ===== Text in every language =====

describe.each(Object.entries({ en, zh, ja, ko }))("%s stopped-agent rows", (locale, messages) => {
  it("renders every state, the error text and the messages without missing translations", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(90);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(36);
    const withError = { ...turn, reasonParams: { agentName: "Atlas", errorText: "spawn ENOENT" } };
    const failedAtLimit = { ...wakeFailed, wake: { ...wakeFailed.wake!, limitResetsAt: RESET } };
    const nameless = stop("exec_failed_turn:t9", { actor: { type: "agent", uuid: "a3", name: "" }, wake: waiting.wake, actions: waiting.actions });
    const all = [run, withError, atLimit, waiting, failedAtLimit, blocked, readOnly, offline, nameless];
    // The list is not reloaded here, so the other rows stay for the next click.
    mockAuthFetch.mockReturnValue(held<unknown>().promise);
    const { onError } = renderList(all, { locale, messages });
    expect(rows()).toHaveLength(all.length);
    const m = messages.pending;
    expect(screen.getAllByText(m.actions.wake).length).toBeGreaterThan(0);
    expect(screen.getAllByText(m.actions.wakeAtReset)).toHaveLength(2);
    expect(screen.getAllByText(m.actions.cancelWake)).toHaveLength(2);
    expect(screen.getAllByText(m.actions.dismiss, { selector: "button" })).toHaveLength(all.length);
    expect(screen.getAllByText(m.wakeNotice.waitingTitle)).toHaveLength(2);
    expect(screen.getByText(m.wakeNotice.failedTitle)).toBeTruthy();
    expect(screen.getByText(m.wakeError.notStarted)).toBeTruthy();
    expect(screen.getByText(m.wakeUnavailable.connectionRemoved)).toBeTruthy();
    expect(screen.getByText(m.errorText.label)).toBeTruthy();
    fireEvent.click(screen.getByText(messages.common.showMore));
    expect(screen.getByText(messages.common.showLess)).toBeTruthy();

    // Each message, with its description.
    actions.dismissFromPending.mockResolvedValue({ success: true });
    fireEvent.click(row(waiting).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(lastToast("success")).toEqual([m.toast.dismissed, expect.objectContaining({ description: m.toast.dismissedWakeStopped })]));
    expect(lastToast("success")[1]?.action?.label).toBe(m.toast.undo);
    fireEvent.click(row(offline).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(lastToast("success")[1]?.description).toBe(m.toast.dismissedBody));
    actions.wakeFromPending.mockResolvedValueOnce({ success: true, wake: { state: "sent", wakeAt: null, limitResetsAt: null, error: null } });
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(lastToast("success")[1]?.description).toBe(m.toast.wakeSentBody));
    actions.wakeFromPending.mockResolvedValueOnce({ success: true, wake: { state: "waiting", wakeAt: WAKE_AT, limitResetsAt: RESET, error: null } });
    fireEvent.click(row(atLimit).getByTestId("pending-action-wake"));
    await waitFor(() => expect(lastToast("success")[0]).toBe(m.toast.wakeAtReset.replace("{agentName}", "Atlas")));

    // What a screen reader hears when a row changes without a message.
    actions.cancelWakeFromPending.mockResolvedValue({ success: true });
    fireEvent.click(row(nameless).getByTestId("pending-action-cancel_wake"));
    await waitFor(() => expect(announcement()).toBe(m.announce.wakeCancelled));
    await act(async () => lastToast("success")[1]!.action!.onClick());
    expect(announcement()).toBe(m.announce.restored);
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["unauthorized", "forbidden", "unsupported", "unavailable"] as const)("shows the refusal \"%s\" of Wake, Cancel wake, Dismiss and Undo", async (code) => {
    const refusal = { success: false, code };
    const text = messages.pending.refusal[code];
    const free = (item: PendingItem, testId: string) => waitFor(() => expect(row(item).getByTestId(testId).getAttribute("aria-disabled")).toBeNull());
    mockAuthFetch.mockReturnValue(held<unknown>().promise);
    actions.wakeFromPending.mockResolvedValue(refusal);
    actions.cancelWakeFromPending.mockResolvedValue(refusal);
    actions.dismissFromPending.mockResolvedValueOnce(refusal).mockResolvedValue({ success: true });
    actions.undoDismissFromPending.mockResolvedValue(refusal);
    const { onError } = renderList([run, waiting, offline], { locale, messages });

    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    fireEvent.click(row(waiting).getByTestId("pending-action-cancel_wake"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    fireEvent.click(row(offline).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(3));
    // Nothing changed for a refused action.
    expect(keys()).toEqual([run.key, waiting.key, offline.key]);
    await free(offline, "pending-action-dismiss");
    fireEvent.click(row(offline).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(keys()).toEqual([run.key, waiting.key]));
    await act(async () => lastToast("success")[1]!.action!.onClick());
    expect(keys()).toEqual([run.key, waiting.key]);

    expect(toast.error.mock.calls).toEqual([[text], [text], [text], [text]]);
    expect(text.trim()).not.toBe("");
    if (locale !== "en") expect(text).not.toBe(en.pending.refusal[code]);
    expect(onError).not.toHaveBeenCalled();
  });
});

// ===== Buttons and states =====

describe("stopped-agent rows: buttons and states", () => {
  it("orders the buttons Wake, Open session, Open, Dismiss, for the screen and the keyboard", () => {
    renderList([run, turn]);
    for (const item of [run, turn]) {
      expect(labels(item)).toEqual(["Wake", "Open session", "Open", "Dismiss"]);
      expect(notices(item)).toEqual([]);
    }
    expect(row(run).getByText("Open").closest("a")?.getAttribute("href")).toBe("/projects/pa/tasks/r1");
    fireEvent.click(row(run).getByText("Open session"));
    expect(presence.openChatForAgent).toHaveBeenCalledWith("a1");
  });

  it("offers \"Wake at reset\" with the reset time in the viewer's time zone", () => {
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    zone.mockReturnValue({ timeZone: "Asia/Tokyo" } as Intl.ResolvedDateTimeFormatOptions);
    renderList([atLimit, { ...run, wake: { ...NO_WAKE, limitResetsAt: RESET } }]);
    for (const key of [atLimit.key, run.key]) {
      const item = stop(key);
      expect(labels(item)).toEqual(["Wake at reset", "Open session", "Open", "Dismiss"]);
      expect(notices(item)).toEqual(["limit"]);
      const notice = row(item).getByTestId("pending-wake-notice");
      expect(notice.textContent).toBe("Atlas has reached its plan limit. The limit resets Dec 26, 12:00 PM.");
      expect(notice.querySelector("time")?.getAttribute("dateTime")).toBe(RESET);
      expect(notice.querySelector("time")?.textContent).toBe("Dec 26, 12:00 PM");
    }
  });

  it("shows a waiting wake with \"Cancel wake\" in place of Wake", () => {
    renderList([waiting]);
    expect(labels(waiting)).toEqual(["Cancel wake", "Open session", "Open", "Dismiss"]);
    expect(notices(waiting)).toEqual(["waiting"]);
    expect(row(waiting).getByText("Waiting for the agent to come online")).toBeTruthy();
    expect(row(waiting).getByText("Chorus sends the wake when Atlas is back online.")).toBeTruthy();
  });

  it("shows a waiting wake alone, also when the agent is at its limit", () => {
    renderList([{ ...waiting, wake: { ...waiting.wake!, limitResetsAt: RESET } }]);
    expect(notices(waiting)).toEqual(["waiting"]);
    expect(labels(waiting)[0]).toBe("Cancel wake");
  });

  it("says why the wake didn't work, and offers Wake and Dismiss again", () => {
    renderList([wakeFailed]);
    expect(labels(wakeFailed)).toEqual(["Wake", "Open session", "Open", "Dismiss"]);
    expect(notices(wakeFailed)).toEqual(["failed"]);
    expect(row(wakeFailed).getByText("The wake didn't work")).toBeTruthy();
    expect(row(wakeFailed).getByText("The agent did not start within 5 minutes.")).toBeTruthy();
  });

  it.each(["notStartedHour", "notBackOnline", "messageWaiting", "terminalOpen", "notSent"] as const)("shows the reason %s like \"The wake didn't work\"", (reason) => {
    renderList([{ ...wakeFailed, wake: { ...wakeFailed.wake!, error: `pending.wakeError.${reason}` } }]);
    expect(notices(wakeFailed)).toEqual(["failed"]);
    expect(row(wakeFailed).getByText(en.pending.wakeError[reason])).toBeTruthy();
  });

  it("shows a failed wake without a stored reason with its title only", () => {
    renderList([{ ...wakeFailed, wake: { ...wakeFailed.wake!, error: null } }]);
    expect(row(wakeFailed).getByTestId("pending-wake-notice").textContent).toBe("The wake didn't work");
  });

  it("shows the failed wake and the plan limit together, with \"Wake at reset\"", () => {
    renderList([{ ...wakeFailed, wake: { ...wakeFailed.wake!, limitResetsAt: RESET } }]);
    expect(notices(wakeFailed)).toEqual(["failed", "limit"]);
    expect(labels(wakeFailed)[0]).toBe("Wake at reset");
  });

  it.each([
    ["connectionRemoved", "This conversation can't be continued: the connection it ran on was removed."],
    ["notContinuable", "This conversation can't be continued."],
    ["fromSession", "Continue it from the session."],
  ])("has no Wake button and says why when the conversation can't be woken (%s)", (reason, text) => {
    renderList([{ ...blocked, wake: { ...NO_WAKE, state: "failed", error: "pending.wakeError.notSent", limitResetsAt: RESET, unavailableReason: `pending.wakeUnavailable.${reason}` } }]);
    expect(labels(blocked)).toEqual(["Open session", "Open", "Dismiss"]);
    expect(notices(blocked)).toEqual(["unavailable"]);
    expect(row(blocked).getByText("Atlas can't be woken from here")).toBeTruthy();
    expect(row(blocked).getByText(text)).toBeTruthy();
  });

  it("has no Wake button and no notice without edit access to the project", () => {
    renderList([readOnly]);
    expect(labels(readOnly)).toEqual(["Open session", "Open", "Dismiss"]);
    expect(notices(readOnly)).toEqual([]);
  });

  it("offers Dismiss and Open on an offline agent, and no Dismiss on other items", () => {
    renderList([offline, proposal]);
    expect(labels(offline)).toEqual(["Open", "Dismiss"]);
    expect(notices(offline)).toEqual([]);
    expect(row(proposal).queryByTestId("pending-action-dismiss")).toBeNull();
    expect(row(proposal).queryByTestId("pending-stop-actions")).toBeNull();
    expect(row(proposal).getByTestId("pending-action-approve_proposal")).toBeTruthy();
  });

  it("names the agent \"The agent\" when the item has no name", () => {
    renderList([stop("exec_interrupted:r7", { actor: undefined, wake: { ...NO_WAKE, limitResetsAt: RESET } })]);
    expect(screen.getByTestId("pending-wake-notice").textContent).toMatch(/^The agent has reached its plan limit\./);
  });

  it("says what Dismiss does, for the pointer, the keyboard and a screen reader", async () => {
    // The tooltip measures its place.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    renderList([run]);
    const dismiss = row(run).getByTestId("pending-action-dismiss");
    const hint = document.getElementById(dismiss.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toBe("Hides this item. The work and the agent stay as they are.");
    expect(hint.className).toContain("sr-only");
    // The text is not part of the button's name.
    expect(dismiss.textContent).toBe("Dismiss");
    expect(dismiss.contains(hint)).toBe(false);

    fireEvent.focus(dismiss);
    const tip = await screen.findByRole("tooltip", { hidden: true });
    expect(tip.textContent).toBe("Hides this item. The work and the agent stay as they are.");
    // The button still points at the text that is always there.
    expect(dismiss.getAttribute("aria-describedby")).toBe(hint.id);
    vi.unstubAllGlobals();
  });

  it("lays the buttons out for a narrow card: the main button beside Dismiss, the links below", () => {
    renderList([run, offline]);
    expect(rows()[0].className).toContain("@container");
    const box = row(run).getByTestId("pending-stop-actions");
    for (const cls of ["grid", "grid-cols-[minmax(0,1fr)_auto]", "@lg:flex", "@lg:flex-wrap"]) expect(box.className.split(/\s+/)).toContain(cls);
    const [wake, links, dismiss] = [row(run).getByTestId("pending-action-wake"), row(run).getByText("Open").closest("div")!, row(run).getByTestId("pending-action-dismiss")];
    for (const cls of ["w-full", "@lg:w-auto"]) expect(wake.className.split(/\s+/)).toContain(cls);
    for (const cls of ["col-span-2", "row-start-2", "flex-wrap", "min-w-0", "@lg:contents"]) expect(links.className.split(/\s+/)).toContain(cls);
    for (const cls of ["col-start-2", "row-start-1", "@lg:ml-auto"]) expect(dismiss.className.split(/\s+/)).toContain(cls);
    // Without a main button the links stay in the first row, beside Dismiss.
    const offlineLinks = row(offline).getByText("Open").closest("div")!;
    expect(offlineLinks.className).not.toContain("row-start-2");
  });

  it("lets the row of tabs wrap instead of running off a narrow screen", () => {
    renderList([run]);
    const list = screen.getByRole("tablist");
    for (const cls of ["flex-wrap", "h-auto", "min-h-9", "max-w-full", "justify-start"]) expect(list.className.split(/\s+/)).toContain(cls);
    expect(list.className.split(/\s+/)).not.toContain("h-9");
    expect(list.parentElement!.className).toContain("min-w-0");
  });
});

// ===== Error text =====

describe("the agent's error text", () => {
  const withError = (errorText: string) => ({ ...turn, reasonParams: { agentName: "Atlas", errorText } });
  const overflow = (scroll: number, client: number) => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(scroll);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(client);
  };

  it("shows a short text in full, with its label and no \"Show more\"", () => {
    overflow(18, 18);
    renderList([withError("exit code 1")]);
    expect(row(turn).getByText("Error from the agent")).toBeTruthy();
    expect(row(turn).getByTestId("pending-error-text").textContent).toBe("exit code 1");
    expect(row(turn).queryByTestId("pending-error-toggle")).toBeNull();
  });

  it("cuts a long text to two lines, and opens and closes it", () => {
    overflow(180, 37);
    const long = "spawn ENOENT ".repeat(60).trim();
    renderList([withError(long)]);
    const text = row(turn).getByTestId("pending-error-text");
    const toggle = row(turn).getByTestId("pending-error-toggle");
    expect(text.className).toContain("line-clamp-2");
    expect(toggle.textContent).toBe("Show more");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe(text.id);

    fireEvent.click(toggle);
    expect(text.className).not.toContain("line-clamp-2");
    expect(toggle.textContent).toBe("Show less");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // All of it, as plain text.
    expect(text.textContent).toBe(long);
    expect(text.children).toHaveLength(0);

    fireEvent.click(toggle);
    expect(text.className).toContain("line-clamp-2");
    expect(row(turn).getByTestId("pending-error-toggle").textContent).toBe("Show more");
  });

  it("offers \"Show more\" once a narrower card cuts the text", () => {
    let measure: () => void = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { measure = callback; } observe() {} disconnect() {} });
    overflow(36, 36);
    renderList([withError("two lines on a wide screen")]);
    expect(row(turn).queryByTestId("pending-error-toggle")).toBeNull();
    overflow(72, 36);
    act(() => measure());
    expect(row(turn).getByTestId("pending-error-toggle").textContent).toBe("Show more");
    vi.unstubAllGlobals();
  });

  it("has no box when the item has no error text", () => {
    renderList([run]);
    expect(row(run).queryByText("Error from the agent")).toBeNull();
  });
});

// ===== Wake =====

describe("Wake", () => {
  const sent = { success: true, wake: { state: "sent", wakeAt: null, limitResetsAt: null, error: null } };

  it("sends the wake for the version seen, drops the row at once and says so, without \"Undo\"", async () => {
    actions.wakeFromPending.mockResolvedValue(sent);
    const reload = held<unknown>();
    mockAuthFetch.mockReturnValue(reload.promise);
    renderList([run, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));

    // The row is gone before the reload returns.
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    expect(actions.wakeFromPending).toHaveBeenCalledWith(run.key, VERSION);
    expect(lastToast("success")).toEqual(["Wake sent to Atlas", { description: "It continues in the same conversation." }]);
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
    expect(mockAuthFetch).toHaveBeenCalledWith("/api/pending");
    expect(screen.getByTestId("pending-tab-execution").textContent).toBe("Execution1");

    await act(async () => reload.finish(listReply([turn])));
    expect(keys()).toEqual([turn.key]);
  });

  it("shows \"Waking…\" while it works, with the other buttons off and a second click ignored", async () => {
    const reply = held<unknown>();
    actions.wakeFromPending.mockReturnValue(reply.promise);
    renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);

    expect(wake.textContent).toBe("Waking…");
    expect(wake.getAttribute("aria-busy")).toBe("true");
    expect(wake.getAttribute("aria-disabled")).toBe("true");
    // It keeps the keyboard focus, so it is not disabled.
    expect((wake as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(wake);
    expect(wake.querySelector("svg")?.getAttribute("class")).toContain("animate-spin");
    for (const name of ["Open session", "Open", "Dismiss"]) {
      expect((row(run).getByText(name).closest("button") as HTMLButtonElement).disabled).toBe(true);
    }
    expect(row(run).queryByRole("link", { name: "Open" })).toBeNull();
    // Another row is not affected.
    expect((row(turn).getByTestId("pending-action-wake") as HTMLButtonElement).getAttribute("aria-disabled")).toBeNull();

    fireEvent.click(wake);
    fireEvent.click(row(run).getByTestId("pending-action-dismiss"));
    expect(actions.wakeFromPending).toHaveBeenCalledTimes(1);
    expect(actions.dismissFromPending).not.toHaveBeenCalled();

    await act(async () => reply.finish({ success: false, code: "forbidden" }));
    expect(row(run).getByTestId("pending-action-wake").textContent).toBe("Wake");
    expect(row(run).getByRole("link", { name: "Open" })).toBeTruthy();
  });

  it("\"Wake at reset\" hides the row until the reset and offers \"Undo\", which brings it back in place", async () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "UTC" } as Intl.ResolvedDateTimeFormatOptions);
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: WAKE_AT, limitResetsAt: RESET, error: null } });
    actions.cancelWakeFromPending.mockResolvedValue({ success: true });
    mockAuthFetch.mockResolvedValue(listReply([run, turn]));
    renderList([run, atLimit, turn]);
    fireEvent.click(row(atLimit).getByTestId("pending-action-wake"));

    await waitFor(() => expect(keys()).toEqual([run.key, turn.key]));
    const [title, options] = lastToast("success");
    expect(title).toBe("Atlas will be woken at the reset");
    expect(options?.description).toBe("Dec 26, 3:00 AM. The item is hidden until then.");
    expect(options?.action?.label).toBe("Undo");
    expect(options?.duration).toBe(8000);
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));

    // "Undo" cancels the wake. The row is back where it was, before the reload returns, and without a message.
    const reload = held<unknown>();
    mockAuthFetch.mockReturnValue(reload.promise);
    toast.success.mockClear();
    await act(async () => options!.action!.onClick());
    expect(actions.cancelWakeFromPending).toHaveBeenCalledWith(atLimit.key, VERSION);
    expect(actions.undoDismissFromPending).not.toHaveBeenCalled();
    expect(keys()).toEqual([run.key, atLimit.key, turn.key]);
    expect(labels(atLimit)[0]).toBe("Wake at reset");
    expect(toast.success).not.toHaveBeenCalled();
    expect(announcement()).toBe("The item is back in the list.");
    expect(pendingCount.refresh).toHaveBeenCalledTimes(2);
    await act(async () => reload.finish(listReply([run, atLimit, turn])));
    expect(keys()).toEqual([run.key, atLimit.key, turn.key]);
  });

  it.each([
    ["did not know a reset time", run],
    ["had loaded an earlier reset time", { ...atLimit, wake: { ...NO_WAKE, limitResetsAt: "2026-12-25T22:00:00.000Z" } }],
  ])("gives the reset time that the server used when the page %s", async (_name, item) => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ timeZone: "UTC" } as Intl.ResolvedDateTimeFormatOptions);
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: WAKE_AT, limitResetsAt: RESET, error: null } });
    renderList([item]);
    fireEvent.click(row(item).getByTestId("pending-action-wake"));
    // The reset itself, not the time 2 minutes later at which the wake goes out.
    await waitFor(() => expect(lastToast("success")?.[1]?.description).toBe("Dec 26, 3:00 AM. The item is hidden until then."));
  });

  it("keeps the row of an offline agent, with \"Cancel wake\" and no message", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValue(listReply([{ ...run, ...waiting, key: run.key, entity: run.entity }, turn]));
    renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);

    await waitFor(() => expect(labels(run)[0]).toBe("Cancel wake"));
    expect(keys()).toEqual([run.key, turn.key]);
    expect(notices(run)).toEqual(["waiting"]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
    // A screen reader hears the change, and the focus stays on the button that changed.
    expect(announcement()).toBe("Waiting for the agent to come online Chorus sends the wake when Atlas is back online.");
    expect(document.activeElement).toBe(row(run).getByTestId("pending-action-cancel_wake"));
  });

  it("shows the wake as kept when the list can't be loaded", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValue({ ok: false });
    renderList([{ ...wakeFailed, key: run.key }, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(labels(run)).toEqual(["Cancel wake", "Open session", "Open", "Dismiss"]));
    expect(notices(run)).toEqual(["waiting"]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(announcement()).toBe("Waiting for the agent to come online Chorus sends the wake when Atlas is back online.");
    // It has asked for the list once more before.
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
  });

  it("asks for the list once more when it can't be loaded, and says the wake is sent when that list has dropped the row", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValueOnce({ ok: false }).mockResolvedValue(listReply([turn]));
    renderList([run, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(lastToast("success")?.[0]).toBe("Wake sent to Atlas"));
    expect(keys()).toEqual([turn.key]);
    expect(announcement()).toBe("");
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
  });

  it("does not put the row back when a newer list has dropped it and the newest reload fails", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    const mine = held<unknown>();
    mockAuthFetch.mockReturnValueOnce(mine.promise).mockResolvedValueOnce(listReply([turn])).mockResolvedValue({ ok: false });
    const utils = renderList([run, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    // Two notifications while its own reload runs: the first list drops the row, the second can't be loaded.
    notify(utils);
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    notify(utils);
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(3));

    await act(async () => mine.finish(listReply([{ ...waiting, key: run.key, entity: run.entity }, turn])));
    expect(keys()).toEqual([turn.key]);
    expect(lastToast("success")?.[0]).toBe("Wake sent to Atlas");
    expect(announcement()).toBe("");
    expect(mockAuthFetch).toHaveBeenCalledTimes(3);
  });

  it("leaves a newer list alone when its own reload comes back too late", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    actions.dismissFromPending.mockResolvedValue({ success: true });
    const mine = held<unknown>();
    const newer = held<unknown>();
    mockAuthFetch.mockReturnValueOnce(mine.promise).mockReturnValueOnce(newer.promise);
    renderList([run, turn, offline]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    // Another action while that reload runs: its list is newer, and no longer has the woken item.
    fireEvent.click(row(offline).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
    await act(async () => newer.finish(listReply([turn])));
    expect(keys()).toEqual([turn.key]);

    await act(async () => mine.finish(listReply([waiting, turn, offline])));
    // The item is not put back, and the list is not asked for again.
    expect(keys()).toEqual([turn.key]);
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
    expect(lastToast("success")[0]).toBe("Wake sent to Atlas");
    expect(announcement()).toBe("");
  });

  it.each([
    ["says the wake is sent when that list has dropped the row", [turn], "Wake sent to Atlas", ""],
    ["says the wake is waiting when that list keeps the row", [{ ...waiting, key: run.key, entity: run.entity }, turn], undefined,
      "Waiting for the agent to come online Chorus sends the wake when Atlas is back online."],
  ])("waits for the list of a later action that is still on its way, and %s", async (_name, newerList, sent, heard) => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    actions.dismissFromPending.mockResolvedValue({ success: true });
    const mine = held<unknown>();
    const newer = held<unknown>();
    mockAuthFetch.mockReturnValueOnce(mine.promise).mockReturnValueOnce(newer.promise);
    renderList([run, turn, offline]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    fireEvent.click(row(offline).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
    toast.success.mockClear();

    // Its own reload comes back first and is too old. Nothing is said yet, and the row stays busy.
    await act(async () => mine.finish(listReply([{ ...waiting, key: run.key, entity: run.entity }, turn, offline])));
    expect(keys()).toEqual([run.key, turn.key]);
    expect(row(run).getByTestId("pending-action-wake").getAttribute("aria-busy")).toBe("true");
    expect(announcement()).toBe("");
    expect(toast.success).not.toHaveBeenCalled();

    await act(async () => newer.finish(listReply(newerList)));
    expect(keys()).toEqual(newerList.map((i) => i.key));
    expect(toast.success.mock.calls.map((call) => call[0])).toEqual(sent ? [sent] : []);
    expect(announcement()).toBe(heard);
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
  });

  it("drops the row and says the wake is sent when the agent is online and takes it next", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValue(listReply([turn]));
    renderList([run, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    await waitFor(() => expect(lastToast("success")?.[0]).toBe("Wake sent to Atlas"));
    expect(announcement()).toBe("");
  });

  it("keeps the row with the reason when the wake could not be sent", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "failed", wakeAt: null, limitResetsAt: null, error: "pending.wakeError.notSent" } });
    const reload = held<unknown>();
    mockAuthFetch.mockReturnValue(reload.promise);
    renderList([run]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(notices(run)).toEqual(["failed"]));
    expect(row(run).getByText("Chorus could not send the wake.")).toBeTruthy();
    expect(labels(run)).toEqual(["Wake", "Open session", "Open", "Dismiss"]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(announcement()).toBe("The wake didn't work Chorus could not send the wake.");
    expect(mockAuthFetch).toHaveBeenCalledTimes(1);
  });

  it("treats a stop that was over when the wake was to be sent as a changed item", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "cancelled", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValue(listReply([turn]));
    renderList([run, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(en.pending.stale));
    expect(keys()).toEqual([turn.key]);
    expect(toast.success).not.toHaveBeenCalled();
  });
});

// ===== Cancel wake =====

describe("Cancel wake", () => {
  it("cancels the waiting wake and shows Wake again in place, without a message", async () => {
    actions.cancelWakeFromPending.mockResolvedValue({ success: true });
    const reload = held<unknown>();
    mockAuthFetch.mockReturnValue(reload.promise);
    renderList([run, waiting, turn]);
    const cancel = row(waiting).getByTestId("pending-action-cancel_wake");
    act(() => cancel.focus());
    fireEvent.click(cancel);
    expect(cancel.getAttribute("aria-busy")).toBe("true");
    expect(cancel.textContent).toBe("Cancel wake");

    await waitFor(() => expect(labels(waiting)).toEqual(["Wake", "Open session", "Open", "Dismiss"]));
    expect(actions.cancelWakeFromPending).toHaveBeenCalledWith(waiting.key, VERSION);
    expect(keys()).toEqual([run.key, waiting.key, turn.key]);
    expect(notices(waiting)).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
    // No message is shown, so a screen reader is told.
    expect(announcement()).toBe("The waiting wake was cancelled.");
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
    expect(mockAuthFetch).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(row(waiting).getByTestId("pending-action-wake"));
  });
});

// ===== Dismiss and Undo =====

describe("Dismiss", () => {
  it("hides the row at once without a confirmation, and \"Undo\" brings it back in place", async () => {
    actions.dismissFromPending.mockResolvedValue({ success: true });
    actions.undoDismissFromPending.mockResolvedValue({ success: true });
    const reload = held<unknown>();
    mockAuthFetch.mockReturnValue(reload.promise);
    renderList([run, offline, turn]);
    fireEvent.click(row(offline).getByTestId("pending-action-dismiss"));

    await waitFor(() => expect(keys()).toEqual([run.key, turn.key]));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(actions.dismissFromPending).toHaveBeenCalledWith(offline.key, VERSION);
    const [title, options] = lastToast("success");
    expect(title).toBe("Hidden from Pending");
    expect(options?.description).toBe("The work and the agent stay as they are.");
    expect(options?.action?.label).toBe("Undo");
    expect(options?.duration).toBe(8000);
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
    expect(mockAuthFetch).toHaveBeenCalledTimes(1);
    await act(async () => reload.finish(listReply([run, turn])));

    const second = held<unknown>();
    mockAuthFetch.mockReturnValue(second.promise);
    toast.success.mockClear();
    await act(async () => options!.action!.onClick());
    expect(actions.undoDismissFromPending).toHaveBeenCalledWith(offline.key, VERSION);
    expect(keys()).toEqual([run.key, offline.key, turn.key]);
    expect(labels(offline)).toEqual(["Open", "Dismiss"]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(announcement()).toBe("The item is back in the list.");
    expect(pendingCount.refresh).toHaveBeenCalledTimes(2);
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
  });

  it("says that the waiting wake was stopped, and \"Undo\" brings the row back with its waiting wake", async () => {
    actions.dismissFromPending.mockResolvedValue({ success: true });
    actions.undoDismissFromPending.mockResolvedValue({ success: true });
    mockAuthFetch.mockResolvedValue(listReply([]));
    renderList([waiting]);
    fireEvent.click(row(waiting).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(screen.getByTestId("pending-empty")).toBeTruthy());
    const [title, options] = lastToast("success");
    expect(title).toBe("Hidden from Pending");
    expect(options?.description).toBe("The waiting wake was stopped.");

    mockAuthFetch.mockReturnValue(held<unknown>().promise);
    await act(async () => options!.action!.onClick());
    expect(actions.undoDismissFromPending).toHaveBeenCalledWith(waiting.key, VERSION);
    expect(actions.cancelWakeFromPending).not.toHaveBeenCalled();
    expect(keys()).toEqual([waiting.key]);
    expect(labels(waiting)).toEqual(["Cancel wake", "Open session", "Open", "Dismiss"]);
    expect(notices(waiting)).toEqual(["waiting"]);
  });

  it("shows the spinner on Dismiss while it works, with the label unchanged", async () => {
    const reply = held<unknown>();
    actions.dismissFromPending.mockReturnValue(reply.promise);
    renderList([run]);
    const dismiss = row(run).getByTestId("pending-action-dismiss");
    fireEvent.click(dismiss);
    expect(dismiss.textContent).toBe("Dismiss");
    expect(dismiss.getAttribute("aria-busy")).toBe("true");
    expect(dismiss.querySelector("svg")?.getAttribute("class")).toContain("animate-spin");
    const wake = row(run).getByTestId("pending-action-wake") as HTMLButtonElement;
    expect(wake.disabled).toBe(true);
    expect(wake.textContent).toBe("Wake");
    await act(async () => reply.finish({ success: true }));
  });

  it("does not bring a dismissed row back when an older reload lands late", async () => {
    const old = held<unknown>();
    mockAuthFetch.mockReturnValueOnce(old.promise);
    const list = opens([run, turn]);
    const tree = () => <NextIntlClientProvider locale="en" messages={en}><PendingList initialItems={list} /></NextIntlClientProvider>;
    const view = render(tree());
    pendingCount.generation += 1;
    view.rerender(tree());
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));

    actions.dismissFromPending.mockResolvedValue({ success: true });
    mockAuthFetch.mockResolvedValue(listReply([turn]));
    fireEvent.click(row(run).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    await act(async () => old.finish(listReply([run, turn])));
    expect(keys()).toEqual([turn.key]);
  });
});

// ===== Keyboard focus after a row leaves =====

describe("keyboard focus after a row leaves", () => {
  beforeEach(() => {
    actions.dismissFromPending.mockResolvedValue({ success: true });
    vi.spyOn(HTMLElement.prototype, "focus");
    // Focus on Dismiss opens its tooltip, which measures itself.
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  });
  afterEach(() => vi.unstubAllGlobals());
  const link = (item: PendingItem) => row(item).getByText(item.entity.title).closest("a");
  /** Whether the page gave the focus to `el` in the way that brings it into view. */
  const broughtIntoView = (el: Element | null) => {
    const focus = vi.mocked(HTMLElement.prototype.focus);
    const options = focus.mock.calls[focus.mock.contexts.lastIndexOf(el as HTMLElement)]?.[0];
    return !options?.preventScroll;
  };
  const dismissWithKeyboard = async (item: PendingItem, left: number) => {
    const dismiss = row(item).getByTestId("pending-action-dismiss");
    act(() => dismiss.focus());
    fireEvent.click(dismiss);
    await waitFor(() => expect(rows()).toHaveLength(left));
  };

  it("goes to the row that takes its place", async () => {
    mockAuthFetch.mockReturnValue(held<unknown>().promise);
    renderList([run, turn, offline]);
    await dismissWithKeyboard(turn, 2);
    expect(document.activeElement).toBe(row(offline).getByText("Orion").closest("a"));
    expect(broughtIntoView(document.activeElement)).toBe(true);
  });

  it("goes to the row before it when the last row leaves, and to the tabs when none is left", async () => {
    mockAuthFetch.mockReturnValue(held<unknown>().promise);
    renderList([run, turn]);
    await dismissWithKeyboard(turn, 1);
    expect(document.activeElement).toBe(row(run).getByText(run.entity.title).closest("a"));
    await dismissWithKeyboard(run, 0);
    expect(document.activeElement).toBe(screen.getByTestId("pending-tab-all"));
  });

  it("tries the rows before it nearest first when no row after it is left", async () => {
    mockAuthFetch.mockReturnValue(held<unknown>().promise);
    renderList([run, turn, wakeFailed, offline]);
    await dismissWithKeyboard(offline, 3);
    expect(document.activeElement).toBe(link(wakeFailed));
  });

  it("goes to the next nearest row before it when the list drops the nearest one too", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValue(listReply([run, turn]));
    renderList([run, turn, offline, wakeFailed]);
    const wake = row(wakeFailed).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(keys()).toEqual([run.key, turn.key]));
    await waitFor(() => expect(document.activeElement).toBe(link(turn)));
  });

  it("goes on when a woken row leaves with the reloaded list", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValue(listReply([turn]));
    renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(lastToast("success")?.[0]).toBe("Wake sent to Atlas"));
    expect(document.activeElement).toBe(row(turn).getByText(turn.entity.title).closest("a"));
    expect(broughtIntoView(document.activeElement)).toBe(true);
  });

  it.each([
    ["Wake", run, "pending-action-wake", "wakeFromPending"],
    ["Cancel wake", waiting, "pending-action-cancel_wake", "cancelWakeFromPending"],
    ["Dismiss", offline, "pending-action-dismiss", "dismissFromPending"],
  ] as const)("goes on when the row of a changed item leaves after %s", async (_name, item, testId, action) => {
    actions[action].mockResolvedValue({ success: false, code: "stale" });
    mockAuthFetch.mockResolvedValue(listReply([turn]));
    renderList([item, turn]);
    const button = row(item).getByTestId(testId);
    act(() => button.focus());
    fireEvent.click(button);
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    expect(document.activeElement).toBe(row(turn).getByText(turn.entity.title).closest("a"));
    expect(broughtIntoView(document.activeElement)).toBe(true);
  });

  it.each([
    ["a woken row", [turn, run, offline], { success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } }],
    ["the row of a changed item", [run, offline, turn], { success: false, code: "stale" }],
  ] as const)("goes to the nearest row that is left when the list drops %s and the row next to it", async (_name, shown, result) => {
    actions.wakeFromPending.mockResolvedValue(result);
    mockAuthFetch.mockResolvedValue(listReply([turn]));
    renderList([...shown]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    await waitFor(() => expect(document.activeElement).toBe(row(turn).getByText(turn.entity.title).closest("a")));
  });

  it("goes on without moving the page when a row that was kept leaves later with the focus still in it", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValueOnce(listReply([{ ...waiting, key: run.key, entity: run.entity }, turn])).mockResolvedValue(listReply([turn]));
    const utils = renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(document.activeElement).toBe(row(run).getByTestId("pending-action-cancel_wake")));
    // The agent comes back and takes the wake: the next list no longer has the row.
    notify(utils);
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    expect(document.activeElement).toBe(link(turn));
    // Nobody did anything, so the page must stay where the reader has scrolled it.
    expect(broughtIntoView(link(turn))).toBe(false);
  });

  it("goes on without moving the page when the kept row leaves with a new list from the server", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    mockAuthFetch.mockResolvedValueOnce(listReply([{ ...waiting, key: run.key, entity: run.entity }, turn])).mockResolvedValue(listReply([turn]));
    const utils = renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(document.activeElement).toBe(row(run).getByTestId("pending-action-cancel_wake")));
    // Pending is clicked while it is open, so the server sends the page again. No event came: the
    // read that this new list starts is the one that no longer has the row.
    utils.rerender(
      <NextIntlClientProvider locale="en" messages={en}>
        <PendingList initialItems={[run, turn]} />
      </NextIntlClientProvider>,
    );
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    expect(document.activeElement).toBe(link(turn));
    expect(broughtIntoView(link(turn))).toBe(false);
  });

  it("brings the next row into view when the list of an event comes while an action waits for the list", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    const mine = held<unknown>();
    const byEvent = held<unknown>();
    mockAuthFetch.mockReturnValueOnce(mine.promise).mockReturnValueOnce(byEvent.promise);
    const utils = renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    notify(utils);
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(2));
    // The event's list is the newer one and comes first. It is the list the action waits for.
    await act(async () => byEvent.finish(listReply([turn])));
    await act(async () => mine.finish(listReply([run, turn])));
    expect(keys()).toEqual([turn.key]);
    expect(document.activeElement).toBe(link(turn));
    expect(broughtIntoView(link(turn))).toBe(true);
  });

  it("brings the next row into view when a kept row leaves while another action on it runs", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    const cancelled = held<{ success: true }>();
    actions.cancelWakeFromPending.mockReturnValue(cancelled.promise);
    const kept = { ...waiting, key: run.key, entity: run.entity };
    mockAuthFetch.mockResolvedValueOnce(listReply([kept, turn])).mockResolvedValueOnce(listReply([turn])).mockReturnValue(held<unknown>().promise);
    const utils = renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(document.activeElement).toBe(row(run).getByTestId("pending-action-cancel_wake")));
    await waitFor(() => expect(row(run).getByTestId("pending-action-cancel_wake").getAttribute("aria-disabled")).toBeNull());
    // The reader cancels the wake, and the agent takes it before the server has answered.
    fireEvent.click(row(run).getByTestId("pending-action-cancel_wake"));
    notify(utils);
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    expect(document.activeElement).toBe(link(turn));
    expect(broughtIntoView(link(turn))).toBe(true);
  });

  it("brings the next row into view after an action on a list that an event had loaded", async () => {
    mockAuthFetch.mockResolvedValueOnce(listReply([run, turn, offline])).mockReturnValue(held<unknown>().promise);
    const utils = renderList([run, turn, offline]);
    notify(utils);
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    await act(async () => {});
    await dismissWithKeyboard(turn, 2);
    expect(document.activeElement).toBe(row(offline).getByText("Orion").closest("a"));
    expect(broughtIntoView(document.activeElement)).toBe(true);
  });

  it("stays on the button when the changed item is still in the list, also when the row leaves later", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: false, code: "stale" });
    const changed = { ...run, version: "2026-12-25T11:00:00.000Z" };
    mockAuthFetch.mockResolvedValueOnce(listReply([changed, turn])).mockResolvedValue(listReply([turn]));
    const utils = renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(en.pending.stale));
    await waitFor(() => expect(wake.getAttribute("aria-busy")).toBeNull());
    expect(document.activeElement).toBe(wake);

    // The focus is taken out of the list, and then a notification reloads it without the row.
    act(() => wake.blur());
    notify(utils);
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    expect(document.activeElement).toBe(document.body);
  });

  it("stays where it was moved to while the list was loading", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    const reload = held<unknown>();
    mockAuthFetch.mockReturnValue(reload.promise);
    renderList([run, turn]);
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    const elsewhere = screen.getByTestId("pending-tab-execution");
    act(() => elsewhere.focus());
    await act(async () => reload.finish(listReply([turn])));
    expect(keys()).toEqual([turn.key]);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("goes on from a woken row that waits for the list while another row leaves", async () => {
    actions.wakeFromPending.mockResolvedValue({ success: true, wake: { state: "waiting", wakeAt: null, limitResetsAt: null, error: null } });
    const dismissed = held<{ success: true }>();
    actions.dismissFromPending.mockReturnValue(dismissed.promise);
    const mine = held<unknown>();
    const newer = held<unknown>();
    mockAuthFetch.mockReturnValueOnce(mine.promise).mockReturnValueOnce(newer.promise);
    renderList([run, turn, offline]);
    fireEvent.click(row(offline).getByTestId("pending-action-dismiss"));
    const wake = row(run).getByTestId("pending-action-wake");
    act(() => wake.focus());
    fireEvent.click(wake);
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalledTimes(1));
    // The other row leaves now. The focus is not in it, so the woken row keeps its turn.
    await act(async () => dismissed.finish({ success: true }));
    expect(keys()).toEqual([run.key, turn.key]);
    expect(document.activeElement).toBe(wake);
    await act(async () => mine.finish(listReply([run, turn])));
    await act(async () => newer.finish(listReply([turn])));
    expect(keys()).toEqual([turn.key]);
    expect(document.activeElement).toBe(row(turn).getByText(turn.entity.title).closest("a"));
  });

  it("stays where it is when the focus was not in the row", async () => {
    mockAuthFetch.mockReturnValue(held<unknown>().promise);
    renderList([run, turn]);
    const elsewhere = screen.getByTestId("pending-tab-execution");
    act(() => elsewhere.focus());
    fireEvent.click(row(run).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(document.activeElement).toBe(elsewhere);
  });
});

// ===== A changed item, and an action that fails =====

describe("a changed item", () => {
  const changedTurn = { ...turn, version: "2026-12-25T11:00:00.000Z", wake: { ...NO_WAKE, state: "failed" as const, error: "pending.wakeError.notStarted" } };

  it.each([
    ["Wake", run, "pending-action-wake", "wakeFromPending"],
    ["Cancel wake", waiting, "pending-action-cancel_wake", "cancelWakeFromPending"],
    ["Dismiss", offline, "pending-action-dismiss", "dismissFromPending"],
  ] as const)("%s does nothing on a changed item, says so, and refreshes the list and the count", async (_name, item, testId, action) => {
    actions[action].mockResolvedValue({ success: false, code: "stale" });
    mockAuthFetch.mockResolvedValue(listReply([changedTurn]));
    renderList([item, turn]);
    fireEvent.click(row(item).getByTestId(testId));

    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(en.pending.stale));
    // The list is the server's again: the item is gone, and the other one shows its new state.
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    expect(notices(turn)).toEqual(["failed"]);
    expect(mockAuthFetch).toHaveBeenCalledTimes(1);
    expect(pendingCount.refresh).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("\"Undo\" on a changed item says so and refreshes the list, without bringing the row back", async () => {
    actions.dismissFromPending.mockResolvedValue({ success: true });
    actions.undoDismissFromPending.mockResolvedValue({ success: false, code: "stale" });
    mockAuthFetch.mockResolvedValue(listReply([turn]));
    renderList([run, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(keys()).toEqual([turn.key]));
    await act(async () => lastToast("success")[1]!.action!.onClick());
    expect(toast.warning).toHaveBeenCalledWith(en.pending.stale);
    expect(keys()).toEqual([turn.key]);
    expect(announcement()).toBe("");
    expect(mockAuthFetch).toHaveBeenCalledTimes(2);
  });
});

describe("an action that fails", () => {
  it.each([
    ["the server's reason", { success: false, code: "forbidden" }, en.pending.refusal.forbidden],
    ["the general message when the server gives none", { success: false }, en.pending.actionFailed],
    ["the general message for a reason the page has no text for", { success: false, code: "other" }, en.pending.actionFailed],
  ])("keeps the row and shows %s", async (_name, result, message) => {
    actions.wakeFromPending.mockResolvedValue(result);
    actions.dismissFromPending.mockResolvedValue(result);
    renderList([run]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    await waitFor(() => expect(row(run).getByTestId("pending-action-wake").getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(row(run).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    expect(keys()).toEqual([run.key]);
    expect(buttons(run)).toBe(5);
    expect(toast.success).not.toHaveBeenCalled();
    expect(mockAuthFetch).not.toHaveBeenCalled();
    expect(pendingCount.refresh).not.toHaveBeenCalled();
  });

  it("shows the general message when the request itself fails, for an action and for \"Undo\"", async () => {
    actions.wakeFromPending.mockRejectedValue(new Error("network"));
    actions.dismissFromPending.mockResolvedValue({ success: true });
    actions.undoDismissFromPending.mockRejectedValue(new Error("network"));
    mockAuthFetch.mockResolvedValue(listReply([run]));
    renderList([run, turn]);
    fireEvent.click(row(run).getByTestId("pending-action-wake"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.pending.actionFailed));
    expect(keys()).toEqual([run.key, turn.key]);
    await waitFor(() => expect(row(run).getByTestId("pending-action-wake").textContent).toBe("Wake"));

    fireEvent.click(row(turn).getByTestId("pending-action-dismiss"));
    await waitFor(() => expect(keys()).toEqual([run.key]));
    await act(async () => lastToast("success")[1]!.action!.onClick());
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(keys()).toEqual([run.key]);
  });
});

describe("a pull request that can be merged", () => {
  const ready: PendingItem = {
    ...stop("pull_request_ready:b1", { actions: ["open", "dismiss"], wake: undefined }),
    category: "human_wait",
    reason: "pending.reason.pullRequestApproved",
    reasonParams: { number: 418, repo: "acme/web", host: "GitHub" },
    version: "a".repeat(40),
    impact: { tasks: 1 },
    pullRequest: { number: 418, repository: "acme/web", url: "https://github.com/acme/web/pull/418" },
  };

  it("has a link to the pull request, and \"Not now\" hides it with an undo", async () => {
    actions.dismissFromPending.mockResolvedValue({ success: true });
    actions.undoDismissFromPending.mockResolvedValue({ success: true });
    mockAuthFetch.mockResolvedValue(listReply([proposal]));
    renderList([ready, proposal]);
    row(ready).getByText("PR #418 in acme/web is approved, and GitHub allows the merge.");
    const link = row(ready).getByRole("link", { name: "Open PR" });
    expect(link.getAttribute("href")).toBe(ready.pullRequest!.url);
    expect(link.getAttribute("target")).toBe("_blank");
    fireEvent.click(row(ready).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(keys()).toEqual([proposal.key]));
    expect(actions.dismissFromPending).toHaveBeenCalledWith(ready.key, ready.version);
    const [title, options] = lastToast("success");
    expect([title, options?.description]).toEqual(["Hidden from Pending", "It comes back when a newer commit is ready to merge."]);
    mockAuthFetch.mockResolvedValue(listReply([ready, proposal]));
    await act(async () => options!.action!.onClick());
    expect(actions.undoDismissFromPending).toHaveBeenCalledWith(ready.key, ready.version);
    await waitFor(() => expect(keys()).toContain(ready.key));
  });

  it("has the label of a pull request that is ready, and no button in the main colour", () => {
    renderList([ready, proposal]);
    const own = row(ready);
    expect(own.getByText("Ready to merge").className).toContain("green");
    expect(own.getByText("Pull request").className).not.toContain("green");
    expect(own.getByRole("link", { name: "Open PR" }).getAttribute("data-variant") ?? own.getByRole("link", { name: "Open PR" }).className).toMatch(/outline|border/);
    // High enough for a finger on a phone.
    for (const control of [own.getByRole("link", { name: "Open PR" }), own.getByRole("button", { name: "Not now" })]) expect(control.className).toContain("max-sm:h-11");
    expect(row(proposal).queryByText("Ready to merge")).toBeNull();
  });

  it("is listed under approvals", async () => {
    renderList([ready, run]);
    expect(screen.getByTestId("pending-tab-approvals").textContent).toContain("1");
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("has every text in %s", (locale, messages) => {
    const { onError } = renderList([ready, { ...ready, key: "pull_request_ready:b2", reason: "pending.reason.pullRequestReviewed" }], { locale, messages });
    expect(rows()).toHaveLength(2);
    expect(screen.getAllByText(messages.branches.label.ready)).toHaveLength(2);
    expect(onError).not.toHaveBeenCalled();
  });
});
