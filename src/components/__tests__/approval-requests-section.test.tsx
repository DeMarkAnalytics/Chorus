// @vitest-environment jsdom
// The "Approval requests" section on item pages: who gets buttons, what closed requests show,
// and that one item's requests never appear on another.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";
import type { ApprovalRequestForViewer } from "@/types/approval-request";

const mocks = vi.hoisted(() => ({
  getApprovalRequestsAction: vi.fn(),
  answerApprovalRequestAction: vi.fn(),
  refreshCount: vi.fn(),
  refreshNumberOnly: vi.fn(),
  onEntityEvent: null as null | (() => void),
  subscribed: [] as string[],
}));
vi.mock("@/app/(dashboard)/pending/approval-request-actions", () => ({
  getApprovalRequestsAction: mocks.getApprovalRequestsAction,
  answerApprovalRequestAction: mocks.answerApprovalRequestAction,
}));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (type: string, uuid: string, cb: () => void) => {
    mocks.onEntityEvent = cb;
    mocks.subscribed.push(`${type}:${uuid}`);
  },
}));
vi.mock("@/contexts/pending-count-context", () => ({
  // The section asks for the list and the number (`refreshAll`), never for the number alone.
  usePendingCount: () => ({ count: 0, generation: 0, refresh: mocks.refreshNumberOnly, refreshAll: mocks.refreshCount }),
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/collapsible-markdown", () => ({
  CollapsibleMarkdown: ({ content }: { content: string }) => <div data-testid="background">{content}</div>,
}));

import { ApprovalRequestsSection } from "@/components/approval-requests-section";

const NOW = new Date("2026-12-24T12:00:00.000Z");

function request(over: Partial<ApprovalRequestForViewer> = {}): ApprovalRequestForViewer {
  return {
    uuid: "req-open", targetType: "task", targetUuid: "task-1",
    question: "Merge it now?", details: "Tests are green.",
    options: [{ id: "merge", label: "Merge" }, { id: "hold", label: "Hold" }],
    recommendedOptionId: "merge", links: [], addressees: [{ type: "user", uuid: "u-olive" }],
    status: "open", createdByUuid: "a-marvin", createdByName: "Marvin",
    selectedOptionId: null, note: null, answeredByUuid: null, answeredByName: null, answeredAt: null, withdrawnAt: null,
    createdAt: "2026-12-24T09:00:00.000Z", updatedAt: "2026-12-24T09:00:00.000Z",
    unavailable: false, canAnswer: true, addresseeNames: ["Olive Owner"], unavailableReason: null,
    ...over,
  };
}
const answered = (over: Partial<ApprovalRequestForViewer> = {}) => request({
  uuid: "req-answered", question: "Combine the PRs?", status: "answered", canAnswer: false, selectedOptionId: "hold",
  note: "Not this week", answeredByUuid: "u-olive", answeredByName: "Olive Owner", answeredAt: "2026-12-23T10:02:00.000Z",
  createdAt: "2026-12-23T08:00:00.000Z", ...over,
});
const withdrawn = (over: Partial<ApprovalRequestForViewer> = {}) => request({
  uuid: "req-withdrawn", question: "Rename the branch?", status: "withdrawn", canAnswer: false,
  withdrawnAt: "2026-12-22T10:00:00.000Z", createdAt: "2026-12-22T08:00:00.000Z", ...over,
});
const loaded = (...requests: ApprovalRequestForViewer[]) => ({ success: true, data: requests });

function Section(props: { targetType?: "task" | "idea" | "proposal" | "document"; targetUuid?: string; locale?: "en" | "zh"; pastShown?: number }) {
  const locale = props.locale ?? "en";
  return (
    <NextIntlClientProvider locale={locale} messages={locale === "zh" ? zh : en}>
      <ApprovalRequestsSection
        targetType={props.targetType ?? "task"}
        targetUuid={props.targetUuid ?? "task-1"}
        className="host-class"
        pastShown={props.pastShown}
      />
    </NextIntlClientProvider>
  );
}
const section = () => screen.findByTestId("approval-requests-section");
const rows = () => screen.getAllByTestId("approval-request");

describe("ApprovalRequestsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.subscribed.length = 0;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("renders nothing for an item with no requests, and nothing when the load fails", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded());
    const { container, unmount } = render(<Section />);
    await waitFor(() => expect(mocks.getApprovalRequestsAction).toHaveBeenCalledWith("task", "task-1"));
    await act(async () => {});
    expect(container.innerHTML).toBe("");
    unmount();

    for (const reply of [{ success: false, code: "NOT_FOUND", error: "x" }, null]) {
      if (reply) mocks.getApprovalRequestsAction.mockResolvedValueOnce(reply);
      else mocks.getApprovalRequestsAction.mockRejectedValueOnce(new Error("offline"));
      const failed = render(<Section />);
      await act(async () => {});
      expect(failed.container.innerHTML).toBe("");
      failed.unmount();
    }
  });

  it("shows an open request with buttons to a person who may answer, with who asked, for whom and how long ago", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(request()));
    render(<Section />);
    const host = await section();
    expect(host.className).toBe("host-class");
    expect(within(host).getByText("Approval requests")).toBeTruthy();
    expect(within(host).getByTestId("approval-open-count").textContent).toBe("1 open");

    const [row] = rows();
    expect(row.getAttribute("data-status")).toBe("open");
    expect(within(row).getByText("Open")).toBeTruthy();
    expect(within(row).getByText("Merge it now?")).toBeTruthy();
    expect(within(row).getByText("From Marvin")).toBeTruthy();
    expect(within(row).getByText("For Olive Owner")).toBeTruthy();
    expect(within(row).getByText("Waiting 3h")).toBeTruthy();
    expect(within(row).getByTestId("background").textContent).toBe("Tests are green.");
    expect(within(row).getAllByTestId("approval-answer-button").map((b) => b.textContent)).toEqual(["MergeRecommended", "Hold"]);
    expect(within(row).queryByTestId("approval-cannot-answer")).toBeNull();
    expect(within(row).queryByTestId("approval-on-hold")).toBeNull();
  });

  it("shows no buttons to a person who may not answer, and says who can", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(
      request({ canAnswer: false, addresseeNames: ["Olive Owner", "Ada Admin"] }),
      request({ uuid: "req-2", canAnswer: false, addresseeNames: [], createdByName: null }),
    ));
    render(<Section />);
    await section();
    expect(screen.queryByTestId("approval-answer-button")).toBeNull();
    const [first, second] = rows();
    expect(within(first).getAllByTestId("approval-answer-text")).toHaveLength(2);
    expect(within(first).getByText("For Olive Owner, Ada Admin")).toBeTruthy();
    expect(within(first).getByTestId("approval-cannot-answer").textContent).toBe("Only Olive Owner, Ada Admin or a workspace admin can answer.");
    // Every named person was removed, and so was the agent.
    expect(within(second).getByTestId("approval-cannot-answer").textContent).toBe("Only a workspace admin can answer.");
    expect(within(second).queryByText(/^For /)).toBeNull();
    expect(within(second).getByText("From Unknown agent")).toBeTruthy();
  });

  it("puts a request on hold, without buttons, while its item is closed or a deployment", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(
      request({ unavailable: true, canAnswer: false, unavailableReason: "closed" }),
      request({ uuid: "req-2", unavailable: true, canAnswer: false, unavailableReason: "deploy" }),
    ));
    render(<Section targetType="idea" targetUuid="idea-1" />);
    await section();
    const [closed, deploy] = rows();
    for (const row of [closed, deploy]) {
      expect(row.getAttribute("data-status")).toBe("on-hold");
      expect(within(row).getByText("On hold")).toBeTruthy();
      expect(within(row).queryByTestId("approval-answer-button")).toBeNull();
      expect(within(row).queryByTestId("approval-cannot-answer")).toBeNull();
    }
    expect(within(closed).getByTestId("approval-on-hold").textContent).toBe(
      "This idea is closed, so the request can't be answered. It can be answered again if the idea is reopened.",
    );
    expect(within(deploy).getByTestId("approval-on-hold").textContent).toBe(
      "This task is a deployment, and deployments have their own approval. The request can't be answered.",
    );
    // Requests on hold are not counted as open.
    expect(screen.queryByTestId("approval-open-count")).toBeNull();
  });

  it("shows closed requests after the open ones, with the answer, person, time and note", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(answered(), request(), withdrawn()));
    render(<Section />);
    await section();
    const [open, done, taken] = rows();
    expect(open.getAttribute("data-status")).toBe("open");

    expect(done.getAttribute("data-status")).toBe("answered");
    expect(within(done).getByText("Combine the PRs?")).toBeTruthy();
    expect(within(done).getByText("Answered")).toBeTruthy();
    expect(within(done).getByText(/^Asked by Marvin · 2026-12-23 \d\d:\d\d$/)).toBeTruthy();
    const outcome = within(done).getByTestId("approval-outcome");
    expect(outcome.textContent).toMatch(/^Hold · Olive Owner · 2026-12-23 \d\d:\d\dNote: Not this week$/);
    expect(within(done).queryByTestId("approval-answer-button")).toBeNull();
    expect(within(done).queryByTestId("approval-answer-text")).toBeNull();

    expect(taken.getAttribute("data-status")).toBe("withdrawn");
    expect(within(taken).getByText("Withdrawn")).toBeTruthy();
    expect(within(taken).getByTestId("approval-outcome").textContent).toMatch(/^Marvin withdrew this request · 2026-12-22 \d\d:\d\d$/);
    expect(screen.getByTestId("approval-open-count").textContent).toBe("1 open");
  });

  it("shows three closed requests and the rest on demand", async () => {
    const past = Array.from({ length: 5 }, (_, i) => answered({ uuid: `past-${i}`, question: `Past ${i}` }));
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(...past));
    render(<Section />);
    await section();
    expect(rows()).toHaveLength(3);
    expect(screen.queryByTestId("approval-open-count")).toBeNull();
    const toggle = screen.getByTestId("approval-past-toggle");
    expect(toggle.textContent).toBe("Show 2 earlier requests");
    fireEvent.click(toggle);
    expect(rows()).toHaveLength(5);
    expect(toggle.textContent).toBe("Show fewer");
    fireEvent.click(toggle);
    expect(rows()).toHaveLength(3);

    cleanup();
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(...past.slice(0, 4)));
    render(<Section />);
    await section();
    expect(screen.getByTestId("approval-past-toggle").textContent).toBe("Show 1 earlier request");
    cleanup();
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(...past.slice(0, 3)));
    render(<Section />);
    await section();
    expect(screen.queryByTestId("approval-past-toggle")).toBeNull();
  });

  it("can keep every closed request behind the toggle where space is tight, and still shows open ones", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(request(), answered(), withdrawn()));
    render(<Section pastShown={0} />);
    await section();
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["open"]);
    const toggle = screen.getByTestId("approval-past-toggle");
    expect(toggle.textContent).toBe("Show 2 earlier requests");
    fireEvent.click(toggle);
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["open", "answered", "withdrawn"]);
  });

  it("shows the answer at once after confirming, refreshes the sidebar count and reloads", async () => {
    const saved = { ...answered({ uuid: "req-open", question: "Merge it now?", selectedOptionId: "merge", note: null }) };
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    let finishReload: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishReload = resolve; }));
    mocks.answerApprovalRequestAction.mockResolvedValue({ success: true, data: saved });
    render(<Section />);
    await section();
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));

    // Before the reload returns, the row already shows the result and has no buttons.
    await waitFor(() => expect(rows()[0].getAttribute("data-status")).toBe("answered"));
    expect(mocks.answerApprovalRequestAction).toHaveBeenCalledWith("req-open", "merge", undefined);
    expect(within(rows()[0]).getByTestId("approval-outcome").textContent).toContain("Merge · Olive Owner");
    expect(screen.queryByTestId("approval-answer-button")).toBeNull();
    expect(screen.queryByTestId("approval-open-count")).toBeNull();
    expect(mocks.refreshCount).toHaveBeenCalledTimes(1);
    expect(mocks.getApprovalRequestsAction).toHaveBeenCalledTimes(2);
    await act(async () => finishReload(loaded(saved)));
    expect(rows()).toHaveLength(1);
  });

  it("has the Pending page read its list again after an answer, also when the person left the item during the save", async () => {
    const saved = { ...answered({ uuid: "req-open", question: "Merge it now?", selectedOptionId: "merge", note: null }) };
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(request()));
    let finishAnswer: (value: unknown) => void = () => {};
    mocks.answerApprovalRequestAction.mockReturnValue(new Promise((resolve) => { finishAnswer = resolve; }));
    const view = render(<Section />);
    await section();
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
    expect(mocks.refreshCount).not.toHaveBeenCalled();

    // The person goes to the Pending page while the answer is being saved.
    view.unmount();
    await act(async () => finishAnswer({ success: true, data: saved }));
    expect(mocks.refreshCount).toHaveBeenCalledTimes(1);
    // The number alone would leave the answered request in the list there.
    expect(mocks.refreshNumberOnly).not.toHaveBeenCalled();
  });

  it("reloads and shows the other person's answer when the request was already answered", async () => {
    const theirs = answered({ uuid: "req-open", question: "Merge it now?", answeredByName: "Ada Admin" });
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(theirs));
    mocks.answerApprovalRequestAction.mockResolvedValue({
      success: false, code: "ALREADY_CLOSED", error: "closed", closed: { request: answered({ uuid: "req-open", answeredByName: "Ada Admin" }), answeredByCaller: false },
    });
    render(<Section />);
    await section();
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
    const closed = await screen.findByTestId("approval-already-closed");
    expect(closed.textContent).toContain("Ada Admin");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByTestId("approval-dialog-close"));

    await waitFor(() => expect(rows()[0].getAttribute("data-status")).toBe("answered"));
    expect(within(rows()[0]).getByTestId("approval-outcome").textContent).toContain("Hold · Ada Admin");
    expect(mocks.refreshCount).toHaveBeenCalledTimes(1);
  });

  it("reloads on a live update, and keeps what it shows when that reload fails", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    render(<Section />);
    await section();
    expect(mocks.subscribed).toContain("task:task-1");

    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    await act(async () => mocks.onEntityEvent?.());
    expect(rows()[0].getAttribute("data-status")).toBe("open");

    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(withdrawn({ uuid: "req-open" })));
    await act(async () => mocks.onEntityEvent?.());
    expect(rows()[0].getAttribute("data-status")).toBe("withdrawn");
    expect(mocks.getApprovalRequestsAction).toHaveBeenCalledTimes(3);
  });

  it("stops showing the requests when the item is gone or no longer the viewer's to open", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request(), answered()));
    render(<Section />);
    await section();
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "NOT_FOUND", error: "Item not found" });
    await act(async () => mocks.onEntityEvent?.());
    expect(screen.queryByTestId("approval-requests-section")).toBeNull();
    expect(screen.queryByText("Merge it now?")).toBeNull();
  });

  it("ignores an older reply that lands after a newer one for the same item", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    render(<Section />);
    await section();
    // Two reloads overlap; the first one to start still sees the request open and finishes last.
    let finishOld: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    await act(async () => mocks.onEntityEvent?.());
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(answered({ uuid: "req-open", question: "Merge it now?" })));
    await act(async () => mocks.onEntityEvent?.());
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["answered"]);
    await act(async () => finishOld(loaded(request())));
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["answered"]);
  });

  it("uses an older reply when the newer load failed", async () => {
    let finishOld: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    render(<Section />);
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    await act(async () => mocks.onEntityEvent?.());
    expect(screen.queryByTestId("approval-requests-section")).toBeNull();
    await act(async () => finishOld(loaded(request())));
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["open"]);
  });

  it("keeps the new item's requests when an answer sent on the previous item returns late", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    const view = render(<Section />);
    await section();
    let finishAnswer: (value: unknown) => void = () => {};
    mocks.answerApprovalRequestAction.mockReturnValueOnce(new Promise((resolve) => { finishAnswer = resolve; }));
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));

    // The person moves on before the answer is back.
    const other = request({ uuid: "req-other", question: "On the second task?", targetUuid: "task-2" });
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(other));
    view.rerender(<Section targetUuid="task-2" />);
    await section();
    expect(screen.getByText("On the second task?")).toBeTruthy();
    // And starts an answer there.
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "half-typed" } });

    // The late answer reloads the first task; that reply must not replace the second task's list,
    // and must not close the confirmation opened on the second task.
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(answered({ uuid: "req-open", question: "Merge it now?" })));
    await act(async () => finishAnswer({ success: true, data: answered({ uuid: "req-open", question: "Merge it now?" }) }));
    await act(async () => {});
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["open"]);
    expect(within(rows()[0]).getByText("On the second task?")).toBeTruthy();
    expect(screen.queryByText("Merge it now?")).toBeNull();
    expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("half-typed");
  });

  it("uses a slow first reply for an item the person came back to, when the reload there failed", async () => {
    let finishFirst: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }));
    const view = render(<Section />);
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(
      loaded(request({ uuid: "req-other", question: "On the second task?", targetUuid: "task-2" })),
    );
    view.rerender(<Section targetUuid="task-2" />);
    await section();
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    view.rerender(<Section />);
    await act(async () => {});
    expect(screen.queryByTestId("approval-requests-section")).toBeNull();

    await act(async () => finishFirst(loaded(request())));
    expect(screen.getByText("Merge it now?")).toBeTruthy();
    expect(screen.queryByText("On the second task?")).toBeNull();
  });

  it("keeps the answer shown when a reload from before the answer lands after it", async () => {
    const saved = answered({ uuid: "req-open", question: "Merge it now?", selectedOptionId: "merge", note: null });
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    render(<Section />);
    await section();
    // A live update starts a reload that still sees the request open, and is slow.
    let finishOld: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    await act(async () => mocks.onEntityEvent?.());
    // The person answers; the reload that should confirm it fails.
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    mocks.answerApprovalRequestAction.mockResolvedValue({ success: true, data: saved });
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
    await waitFor(() => expect(rows()[0].getAttribute("data-status")).toBe("answered"));
    await act(async () => {});

    await act(async () => finishOld(loaded(request())));
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["answered"]);
    expect(screen.queryByTestId("approval-answer-button")).toBeNull();
  });

  it("does not bring an answered request back as open after the person leaves and comes back", async () => {
    const saved = answered({ uuid: "req-open", question: "Merge it now?", selectedOptionId: "merge", note: null });
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    const view = render(<Section />);
    await section();
    let finishOld: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    await act(async () => mocks.onEntityEvent?.());
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    mocks.answerApprovalRequestAction.mockResolvedValue({ success: true, data: saved });
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
    await waitFor(() => expect(rows()[0].getAttribute("data-status")).toBe("answered"));
    await act(async () => {});

    mocks.getApprovalRequestsAction.mockResolvedValueOnce(
      loaded(request({ uuid: "req-other", question: "On the second task?", targetUuid: "task-2" })),
    );
    view.rerender(<Section targetUuid="task-2" />);
    await waitFor(() => expect(screen.getByText("On the second task?")).toBeTruthy());
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    view.rerender(<Section />);
    await act(async () => {});

    // The reload from before the answer lands last. It still holds the request as open.
    await act(async () => finishOld(loaded(request())));
    expect(screen.queryByTestId("approval-answer-button")).toBeNull();
    expect(screen.queryByText("Merge it now?")).toBeNull();
  });

  it("does not bring the request back as open when the answer returned while the person was on another item", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    const view = render(<Section />);
    await section();
    let finishOld: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    await act(async () => mocks.onEntityEvent?.());
    let finishAnswer: (value: unknown) => void = () => {};
    mocks.answerApprovalRequestAction.mockReturnValueOnce(new Promise((resolve) => { finishAnswer = resolve; }));
    fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));

    // The person leaves; the answer comes back while the other item is shown.
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded());
    view.rerender(<Section targetUuid="task-2" />);
    await act(async () => {});
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    await act(async () => finishAnswer({ success: true, data: answered({ uuid: "req-open", question: "Merge it now?" }) }));
    await act(async () => {});

    // Back on the first item its reload fails, and the reload from before the answer lands last.
    mocks.getApprovalRequestsAction.mockResolvedValueOnce({ success: false, code: "FAILED", error: "x" });
    view.rerender(<Section />);
    await act(async () => {});
    await act(async () => finishOld(loaded(request())));
    expect(screen.queryByTestId("approval-answer-button")).toBeNull();
    expect(screen.queryByText("Merge it now?")).toBeNull();
  });

  it("keeps a confirmation opened on another request when an earlier answer on the same item returns late", async () => {
    const two = () => loaded(request(), request({ uuid: "req-second", question: "Ship the second one?" }));
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(two());
    const view = render(<Section />);
    await section();
    let finishAnswer: (value: unknown) => void = () => {};
    mocks.answerApprovalRequestAction.mockReturnValueOnce(new Promise((resolve) => { finishAnswer = resolve; }));
    fireEvent.click(within(rows()[0]).getAllByTestId("approval-answer-button")[0]);
    fireEvent.click(screen.getByTestId("approval-dialog-confirm"));

    // Away and back, which drops the first confirmation; then a second one on the other request.
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded());
    view.rerender(<Section targetUuid="task-2" />);
    await act(async () => {});
    mocks.getApprovalRequestsAction.mockResolvedValue(two());
    view.rerender(<Section />);
    await section();
    expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
    fireEvent.click(within(rows()[1]).getAllByTestId("approval-answer-button")[0]);
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "half-typed" } });

    await act(async () => finishAnswer({ success: true, data: answered({ uuid: "req-open", question: "Merge it now?" }) }));
    await act(async () => {});
    expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("half-typed");
  });

  it("never shows the previous item's requests after moving to another item", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
    const view = render(<Section />);
    await section();

    // The next item's load is still running: the first item's request must be gone already.
    let finishSecond: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishSecond = resolve; }));
    view.rerender(<Section targetType="proposal" targetUuid="proposal-2" />);
    expect(screen.queryByTestId("approval-requests-section")).toBeNull();
    expect(screen.queryByText("Merge it now?")).toBeNull();
    expect(mocks.getApprovalRequestsAction).toHaveBeenLastCalledWith("proposal", "proposal-2");

    await act(async () => finishSecond(loaded(answered({ targetType: "proposal", targetUuid: "proposal-2" }))));
    expect(screen.getByText("Combine the PRs?")).toBeTruthy();
    expect(screen.queryByText("Merge it now?")).toBeNull();
  });

  it("drops a slow answer for the item the person has already left", async () => {
    let finishFirst: (value: unknown) => void = () => {};
    mocks.getApprovalRequestsAction.mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }));
    const view = render(<Section />);
    mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded());
    view.rerender(<Section targetUuid="task-2" />);
    await act(async () => {});
    await act(async () => finishFirst(loaded(request())));
    expect(screen.queryByTestId("approval-requests-section")).toBeNull();
    expect(screen.queryByText("Merge it now?")).toBeNull();
  });

  it("collapses the closed requests again on the next item", async () => {
    const past = Array.from({ length: 5 }, (_, i) => answered({ uuid: `past-${i}`, question: `Past ${i}` }));
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(...past));
    const view = render(<Section />);
    await section();
    fireEvent.click(screen.getByTestId("approval-past-toggle"));
    expect(rows()).toHaveLength(5);
    view.rerender(<Section targetUuid="task-2" />);
    await section();
    expect(rows()).toHaveLength(3);
  });

  it("keeps the waiting time fresh while a request is open, and stops the timer when none is", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(request({ createdAt: "2026-12-24T11:58:30.000Z" })));
    const view = render(<Section />);
    // Runs the effect that starts the timer; finding the text doesn't wait for it.
    await act(async () => {});
    expect(screen.getByText("Waiting 1 min")).toBeTruthy();
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText("Waiting 2 min")).toBeTruthy();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);

    render(<Section />);
    await act(async () => {});
    expect(vi.getTimerCount()).toBe(1);
    mocks.getApprovalRequestsAction.mockResolvedValue(loaded(answered()));
    await act(async () => mocks.onEntityEvent?.());
    expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["answered"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is translated in Chinese", async () => {
    mocks.getApprovalRequestsAction.mockResolvedValue(
      loaded(request({ canAnswer: false, addresseeNames: ["Olive Owner", "Ada Admin"] }), answered()),
    );
    render(<Section locale="zh" />);
    const host = await section();
    expect(within(host).getByText("审批请求")).toBeTruthy();
    expect(within(host).getByText("1 个待回复")).toBeTruthy();
    // Names are joined with the locale's own separator.
    expect(within(host).getByText("发给 Olive Owner、Ada Admin")).toBeTruthy();
    expect(within(host).getByText("只有 Olive Owner、Ada Admin 或工作区管理员可以回复。")).toBeTruthy();
    expect(within(host).getByText("已回复")).toBeTruthy();
  });
  describe("when a live update closes a request whose confirmation is open", () => {
    const theirs = () => answered({ uuid: "req-open", question: "Merge it now?", answeredByName: "Ada Admin" });
    async function openThenLoseTheRequest(next: ApprovalRequestForViewer) {
      mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request(), request({ uuid: "req-2", question: "Second?" })));
      const view = render(<Section />);
      await section();
      fireEvent.click(within(rows()[0]).getAllByTestId("approval-answer-button")[0]);
      fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "half-typed" } });
      mocks.getApprovalRequestsAction.mockResolvedValue(loaded(next, withdrawn({ uuid: "req-2", question: "Second?" })));
      await act(async () => mocks.onEntityEvent?.());
      return view;
    }

    it.each([
      ["answered by someone else", () => theirs(), "answered"],
      ["put on hold", () => request({ unavailable: true, canAnswer: false, unavailableReason: "closed" }), "on-hold"],
      ["no longer the viewer's to answer", () => request({ canAnswer: false }), "open"],
    ])("keeps the confirmation open with its note while the request is %s, and updates the rows behind it", async (_name, next, status) => {
      await openThenLoseTheRequest(next());
      expect(rows().map((row) => row.getAttribute("data-status"))).toEqual([status, "withdrawn"]);
      expect(screen.queryByTestId("approval-answer-button")).toBeNull();
      expect(screen.getByTestId("approval-answer-dialog")).toBeTruthy();
      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("half-typed");
    });

    it("keeps the confirmation and its note when the item has no requests left", async () => {
      mocks.getApprovalRequestsAction.mockResolvedValueOnce(loaded(request()));
      render(<Section />);
      await section();
      fireEvent.click(screen.getAllByTestId("approval-answer-button")[0]);
      fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "half-typed" } });
      mocks.getApprovalRequestsAction.mockResolvedValue(loaded());
      await act(async () => mocks.onEntityEvent?.());
      expect(screen.queryByTestId("approval-requests-section")).toBeNull();
      expect(screen.getByTestId("approval-answer-dialog")).toBeTruthy();
      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("half-typed");
      fireEvent.click(within(screen.getByTestId("approval-answer-dialog")).getByText("Cancel"));
      expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
    });

    it("sends nothing and loads nothing more when the person cancels", async () => {
      await openThenLoseTheRequest(theirs());
      const loads = mocks.getApprovalRequestsAction.mock.calls.length;
      fireEvent.click(within(screen.getByTestId("approval-answer-dialog")).getByText("Cancel"));
      expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
      expect(within(rows()[0]).getByTestId("approval-outcome").textContent).toContain("Hold · Ada Admin");
      expect(mocks.getApprovalRequestsAction).toHaveBeenCalledTimes(loads);
      expect(mocks.answerApprovalRequestAction).not.toHaveBeenCalled();
      expect(mocks.refreshCount).not.toHaveBeenCalled();
    });

    it("says who answered when the person confirms, then reloads once on close", async () => {
      await openThenLoseTheRequest(theirs());
      mocks.answerApprovalRequestAction.mockResolvedValue({
      success: false, code: "ALREADY_CLOSED", error: "closed", closed: { request: answered({ uuid: "req-open", answeredByName: "Ada Admin" }), answeredByCaller: false },
    });
      fireEvent.click(screen.getByTestId("approval-dialog-confirm"));
      expect((await screen.findByTestId("approval-already-closed")).textContent).toContain("Ada Admin");
      const loads = mocks.getApprovalRequestsAction.mock.calls.length;
      fireEvent.click(screen.getByTestId("approval-dialog-close"));
      expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
      await waitFor(() => expect(mocks.getApprovalRequestsAction).toHaveBeenCalledTimes(loads + 1));
      expect(rows()[0].getAttribute("data-status")).toBe("answered");
      expect(mocks.refreshCount).toHaveBeenCalledTimes(1);
    });

    it("does not carry an open confirmation over to the next item, or back to this one", async () => {
      const view = await openThenLoseTheRequest(theirs());
      mocks.getApprovalRequestsAction.mockResolvedValue(loaded(answered({ uuid: "req-other", question: "Other item" })));
      view.rerender(<Section targetUuid="task-2" />);
      expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
      await section();
      expect(rows().map((row) => row.getAttribute("data-status"))).toEqual(["answered"]);
      view.rerender(<Section />);
      await act(async () => {});
      expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
    });
  });

});
