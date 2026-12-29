// @vitest-environment jsdom
// The shared approval request card and its confirmation: answers as buttons or text, the
// confirmation with its note, and what a person sees for each result of answering.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";

const actions = vi.hoisted(() => ({ answerApprovalRequestAction: vi.fn(), getApprovalRequestsAction: vi.fn() }));
vi.mock("@/app/(dashboard)/pending/approval-request-actions", () => actions);
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
// The Markdown renderer has its own tests; here the background only needs to be there.
vi.mock("@/components/collapsible-markdown", () => ({
  CollapsibleMarkdown: ({ content, guardOutside }: { content: string; guardOutside?: boolean }) => (
    <div data-testid="background" data-guarded={guardOutside}>{content}</div>
  ),
}));

import {
  ApprovalAnswerDialog,
  ApprovalRequestCard,
  ApprovalRequestOutcome,
} from "@/components/approval-request-card";
import type { ApprovalOption, ApprovalRequestForPage } from "@/types/approval-request";

const REQUEST = {
  uuid: "req-1",
  question: "Combine the two pull requests?",
  details: "Both touch **the pending list**.",
  options: [
    { id: "combine", label: "Combine", description: "One pull request" },
    { id: "separate", label: "Keep separate" },
  ],
  recommendedOptionId: "combine",
  links: [
    { label: "First PR", url: "https://example.com/pr/1" },
    { label: "", url: "http://example.com/pr/2" },
    { label: "Script", url: "javascript:alert(1)" },
  ],
};
const ANSWERED = {
  ...REQUEST, status: "answered", selectedOptionId: "separate", note: "Not this week",
  answeredByName: "Olive Owner", answeredAt: "2026-12-24T10:02:00.000Z", withdrawnAt: null, createdByName: "Marvin",
};

const MESSAGES = { en, zh, ja, ko };

interface HostProps {
  request?: Parameters<typeof ApprovalRequestCard>[0]["request"];
  canAnswer?: boolean;
  askerName?: string | null;
  onAnswered?: (request: ApprovalRequestForPage) => void;
  onStale?: () => void;
}

/** What a page does with the two parts: the card picks an answer, the page shows its confirmation. */
function Host({ request = REQUEST, canAnswer = true, askerName = "Marvin", onAnswered, onStale }: HostProps) {
  const [option, setOption] = useState<ApprovalOption | null>(null);
  return (
    <>
      <ApprovalRequestCard request={request} onChoose={canAnswer ? setOption : undefined} meta={<span>meta line</span>}>
        <span>extra control</span>
      </ApprovalRequestCard>
      {option && (
        <ApprovalAnswerDialog
          request={request}
          option={option}
          askerName={askerName}
          onCancel={() => setOption(null)}
          onAnswered={(answered) => {
            setOption(null);
            onAnswered?.(answered);
          }}
          onStale={() => {
            setOption(null);
            onStale?.();
          }}
        />
      )}
    </>
  );
}

function renderCard(props: HostProps = {}, locale: keyof typeof MESSAGES = "en") {
  const onAnswered = vi.fn();
  const onStale = vi.fn();
  render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <Host onAnswered={onAnswered} onStale={onStale} {...props} />
    </NextIntlClientProvider>,
  );
  return { onAnswered, onStale };
}

const answerButton = (label: string) =>
  screen.getAllByTestId("approval-answer-button").find((b) => b.textContent?.includes(label)) as HTMLElement;
const openDialog = (label = "Keep separate") => {
  fireEvent.click(answerButton(label));
  return screen.getByTestId("approval-answer-dialog");
};
const confirm = () => fireEvent.click(screen.getByTestId("approval-dialog-confirm"));

describe("ApprovalRequestCard", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it("focuses confirm when the answer dialog opens", () => {
    renderCard();
    const dialog = openDialog();
    expect(document.activeElement).toBe(within(dialog).getByTestId("approval-dialog-confirm"));
  });

  it("shows the question, background, safe links and one button per answer, with the recommended one marked", () => {
    renderCard();
    expect(screen.getByText("Combine the two pull requests?")).toBeTruthy();
    expect(screen.getByText("meta line")).toBeTruthy();
    expect(screen.getByTestId("background").textContent).toBe("Both touch **the pending list**.");
    expect(screen.getByTestId("background").getAttribute("data-guarded")).toBe("true");
    expect(screen.getByText("extra control")).toBeTruthy();

    const links = screen.getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["(example.com) First PR", "https://example.com/pr/1"],
      ["(example.com) http://example.com/pr/2", "http://example.com/pr/2"],
    ]);
    // The host's box cuts off the underline of the link, so the label has its own.
    expect(screen.getByText("First PR").className).toBe("group-hover:underline");
    for (const link of links) {
      expect(link.classList.contains("group")).toBe(true);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }

    const buttons = screen.getAllByTestId("approval-answer-button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0].textContent).toBe("CombineRecommended");
    expect(buttons[0].getAttribute("data-recommended")).toBe("true");
    expect(buttons[0].getAttribute("data-variant")).toBe("default");
    expect(buttons[1].textContent).toBe("Keep separate");
    expect(buttons[1].getAttribute("data-recommended")).toBeNull();
    expect(buttons[1].getAttribute("data-variant")).toBe("outline");
    expect(screen.getByText("One pull request")).toBeTruthy();
    expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
  });

  it("opens a link to this Chorus server in the same tab and any other address in a new one", () => {
    renderCard({
      request: {
        ...REQUEST,
        links: [
          { label: "The task", url: `${window.location.origin}/projects/p1/tasks/t1?tab=activity` },
          { label: "Elsewhere", url: "https://example.com/x" },
        ],
      },
    });
    const [own, other] = screen.getAllByRole("link");
    expect(own.textContent).toBe("The task");
    expect(own.getAttribute("href")).toBe("/projects/p1/tasks/t1?tab=activity");
    expect(own.getAttribute("target")).toBeNull();
    expect(own.getAttribute("rel")).toBeNull();
    expect(other.getAttribute("href")).toBe("https://example.com/x");
    expect(other.getAttribute("target")).toBe("_blank");
    expect(other.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("leaves out the background and the links when the request has none, and marks nothing without a recommendation", () => {
    renderCard({
      request: { ...REQUEST, details: null, links: [], recommendedOptionId: null, options: [{ id: "a", label: "Yes" }, { id: "b", label: "No" }] },
    });
    expect(screen.queryByTestId("background")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText("Recommended")).toBeNull();
    // Without descriptions the answers sit in one wrapping row.
    expect(screen.getByRole("list", { name: "Answers" }).className).toContain("flex-wrap");
  });

  it("lists the answers as text, with no button, for a person who may not answer", () => {
    renderCard({ canAnswer: false });
    expect(screen.queryByTestId("approval-answer-button")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getAllByTestId("approval-answer-text").map((el) => el.textContent)).toEqual(["CombineRecommended", "Keep separate"]);
    expect(screen.getByText("One pull request")).toBeTruthy();
  });

  it("marks every text part to wrap and each answer button to grow, so long text stays inside the card", () => {
    const long = "W".repeat(300);
    renderCard({
      request: {
        ...REQUEST,
        question: long,
        options: Array.from({ length: 5 }, (_, i) => ({ id: `o${i}`, label: `${i}${"L".repeat(39)}` })),
        links: [{ label: "x".repeat(100), url: `https://example.com/${"p".repeat(500)}` }],
      },
    });
    expect(screen.getByText(long).className).toContain("[overflow-wrap:anywhere]");
    const buttons = screen.getAllByTestId("approval-answer-button");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      expect(button.className).toContain("whitespace-normal");
      expect(button.className).toContain("h-auto");
      expect(button.className).toContain("max-w-full");
    }
    expect(screen.getByRole("link").className).toContain("[overflow-wrap:anywhere]");
    expect(screen.getByTestId("approval-request-card").className).toContain("min-w-0");
  });

  it("confirms with the chosen answer and a trimmed note, then reports the saved request", async () => {
    actions.answerApprovalRequestAction.mockResolvedValue({ success: true, data: ANSWERED });
    const { onAnswered, onStale } = renderCard();
    const dialog = openDialog("Combine");
    expect(within(dialog).getByText("Confirm your answer")).toBeTruthy();
    expect(within(dialog).getByText("Combine the two pull requests?")).toBeTruthy();
    expect(within(dialog).getByText("Combine")).toBeTruthy();
    expect(within(dialog).getByText("One pull request")).toBeTruthy();
    expect(within(dialog).getByText("An answer is final. The agent that asked is told as soon as you confirm.")).toBeTruthy();
    expect(within(dialog).getByText("0 / 2,000")).toBeTruthy();
    expect(actions.answerApprovalRequestAction).not.toHaveBeenCalled();

    const note = within(dialog).getByLabelText("Note (optional)") as HTMLTextAreaElement;
    expect(note.maxLength).toBe(2_000);
    fireEvent.change(note, { target: { value: "  Go ahead  " } });
    expect(within(dialog).getByText("12 / 2,000")).toBeTruthy();
    confirm();

    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith(ANSWERED));
    expect(actions.answerApprovalRequestAction).toHaveBeenCalledWith("req-1", "combine", "Go ahead");
    expect(toast.success).toHaveBeenCalledWith("Answer sent to Marvin");
    expect(onStale).not.toHaveBeenCalled();
    expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
  });

  it("sends no note when it is left empty, and names an unknown agent in the toast", async () => {
    actions.answerApprovalRequestAction.mockResolvedValue({ success: true, data: ANSWERED });
    renderCard({ askerName: null });
    const dialog = openDialog();
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "   " } });
    confirm();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Answer sent to Unknown agent"));
    expect(actions.answerApprovalRequestAction).toHaveBeenCalledWith("req-1", "separate", undefined);
  });

  it("says when the note has reached its limit", () => {
    renderCard();
    const dialog = openDialog();
    expect(within(dialog).queryByText("A note can be at most 2,000 characters.")).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "n".repeat(2_000) } });
    expect(within(dialog).getByText("A note can be at most 2,000 characters.")).toBeTruthy();
    expect(within(dialog).getByText("2,000 / 2,000")).toBeTruthy();
  });

  it("cancels without sending anything", () => {
    const { onAnswered, onStale } = renderCard();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByText("Cancel"));
    expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
    expect(actions.answerApprovalRequestAction).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(onStale).not.toHaveBeenCalled();
  });

  const alreadyClosed = (closed?: { request: object; answeredByCaller: boolean }) =>
    actions.answerApprovalRequestAction.mockResolvedValueOnce({ success: false, code: "ALREADY_CLOSED", error: "closed", closed });

  it("shows who answered and what when someone else answered first, as a status and not an error", async () => {
    alreadyClosed({ request: ANSWERED, answeredByCaller: false });
    const { onAnswered, onStale } = renderCard();
    const dialog = openDialog("Combine");
    confirm();

    const closed = await within(dialog).findByTestId("approval-already-closed");
    // The answer's own reply says it, so the item is not listed again.
    expect(actions.getApprovalRequestsAction).not.toHaveBeenCalled();
    expect(closed.getAttribute("role")).toBe("status");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).getByText("This request is already closed")).toBeTruthy();
    expect(within(closed).getByText("Someone answered this request before you. Your answer was not saved.")).toBeTruthy();
    const outcome = within(closed).getByTestId("approval-outcome");
    expect(outcome.textContent).toContain("Keep separate");
    expect(outcome.textContent).toContain("Olive Owner");
    expect(outcome.textContent).toContain("Not this week");
    expect(within(dialog).queryByLabelText("Note (optional)")).toBeNull();
    expect(within(dialog).queryByTestId("approval-dialog-confirm")).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByTestId("approval-dialog-close"));
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
  });

  it("says a request was withdrawn first, and falls back to a plain message when the result cannot be read", async () => {
    alreadyClosed({
      request: { ...ANSWERED, status: "withdrawn", selectedOptionId: null, note: null, answeredByName: null, answeredAt: null, withdrawnAt: "2026-12-24T09:00:00.000Z" },
      answeredByCaller: false,
    });
    const { onStale } = renderCard();
    let dialog = openDialog();
    confirm();
    let closed = await within(dialog).findByTestId("approval-already-closed");
    expect(within(closed).getByText("This request was withdrawn before you answered. Your answer was not saved.")).toBeTruthy();
    expect(within(closed).getByTestId("approval-outcome").textContent).toContain("Marvin withdrew this request");
    // Escape closes it the same way as the button.
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onStale).toHaveBeenCalledTimes(1);

    alreadyClosed();
    dialog = openDialog();
    confirm();
    closed = await within(dialog).findByTestId("approval-already-closed");
    expect(within(closed).getByText("This request was answered or withdrawn before you answered. Your answer was not saved.")).toBeTruthy();
    expect(within(closed).queryByTestId("approval-outcome")).toBeNull();
    fireEvent.click(within(dialog).getByTestId("approval-dialog-close"));
    expect(onStale).toHaveBeenCalledTimes(2);
  });

  it.each(["en", "zh", "ja", "ko"] as const)("says so when the earlier answer was the person's own (%s)", async (locale) => {
    alreadyClosed({ request: ANSWERED, answeredByCaller: true });
    renderCard({}, locale);
    const dialog = openDialog("Combine");
    confirm();
    const closed = await within(dialog).findByTestId("approval-already-closed");
    const texts = MESSAGES[locale].approvalRequests.alreadyClosed;
    expect(within(closed).getByText(texts.answeredByYou)).toBeTruthy();
    expect(within(closed).queryByText(texts.answered)).toBeNull();
    expect(within(closed).getByTestId("approval-outcome").textContent).toContain("Keep separate");
  });

  it.each([
    ["CONFLICT", "This item was moved to another project while you were answering, so nothing was saved. Try again."],
    ["UNAUTHORIZED", "Your session has expired. Sign in again, then answer."],
    ["INVALID_PARAM", "The answer could not be saved. Check that the note is at most 2,000 characters, then try again."],
    ["INVALID_ARGS", "The answer could not be saved. Check that the note is at most 2,000 characters, then try again."],
    ["FAILED", "The answer could not be saved. Try again."],
    ["TOO_MANY_OPEN", "The answer could not be saved. Try again."],
  ])("shows the text for %s and lets the person try again", async (code, text) => {
    actions.answerApprovalRequestAction.mockResolvedValueOnce({ success: false, code, error: "English for logs" });
    const { onAnswered, onStale } = renderCard();
    const dialog = openDialog();
    fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "kept" } });
    confirm();
    expect((await within(dialog).findByRole("alert")).textContent).toBe(text);
    expect(within(dialog).queryByText("English for logs")).toBeNull();

    // The note is kept, and a second try can succeed.
    expect((within(dialog).getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("kept");
    actions.answerApprovalRequestAction.mockResolvedValueOnce({ success: true, data: ANSWERED });
    confirm();
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith(ANSWERED));
    expect(actions.answerApprovalRequestAction).toHaveBeenCalledTimes(2);
    expect(onStale).not.toHaveBeenCalled();
  });

  it.each([
    ["NOT_FOUND", "This request no longer exists, or you can no longer open its item."],
    ["NOT_ALLOWED", "Only the people this request is addressed to, or a workspace admin, can answer it."],
    ["TARGET_CLOSED", "The item was closed, so this request can't be answered now. It can be answered again if the item is reopened."],
    ["DEPLOY_NOT_ALLOWED", "This task is now a deployment, and deployments have their own approval. The request can't be answered."],
  ])("shows the text for %s, offers only Close, and reloads the host", async (code, text) => {
    actions.answerApprovalRequestAction.mockResolvedValue({ success: false, code, error: "English for logs" });
    const { onStale } = renderCard();
    const dialog = openDialog();
    confirm();
    expect((await within(dialog).findByRole("alert")).textContent).toBe(text);
    expect(within(dialog).queryByTestId("approval-dialog-confirm")).toBeNull();
    expect((within(dialog).getByLabelText("Note (optional)") as HTMLTextAreaElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByTestId("approval-dialog-close"));
    expect(onStale).toHaveBeenCalledTimes(1);
  });

  it("treats a thrown action as a failure the person can retry", async () => {
    actions.answerApprovalRequestAction.mockRejectedValue(new Error("network"));
    renderCard();
    const dialog = openDialog();
    confirm();
    expect((await within(dialog).findByRole("alert")).textContent).toBe("The answer could not be saved. Try again.");
    expect(within(dialog).getByTestId("approval-dialog-confirm")).toBeTruthy();
  });

  it("cannot be closed or sent twice while the answer is on its way", async () => {
    let finish: (value: unknown) => void = () => {};
    actions.answerApprovalRequestAction.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { onAnswered, onStale } = renderCard();
    const dialog = openDialog();
    confirm();
    const button = await within(dialog).findByText("Sending…");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByTestId("approval-answer-dialog")).toBeTruthy();
    expect(actions.answerApprovalRequestAction).toHaveBeenCalledTimes(1);
    expect(onStale).not.toHaveBeenCalled();
    finish({ success: true, data: ANSWERED });
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
  });

  it("hands the pressed answer to the page and shows no confirmation of its own", () => {
    const onChoose = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ApprovalRequestCard request={REQUEST} onChoose={onChoose} />
      </NextIntlClientProvider>,
    );
    fireEvent.click(answerButton("Keep separate"));
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(onChoose.mock.calls[0][0]).toEqual({ id: "separate", label: "Keep separate" });
    expect(screen.queryByTestId("approval-answer-dialog")).toBeNull();
  });

  it.each([
    ["zh", "推荐", "确认你的回复", "确认回复"],
    ["ja", "推奨", "回答を確認", "回答を確定"],
    ["ko", "추천", "답변 확인", "답변 확정"],
  ] as const)("is translated in %s", (locale, recommended, title, confirmLabel) => {
    renderCard({}, locale);
    expect(screen.getByText(recommended)).toBeTruthy();
    const dialog = openDialog("Keep separate");
    expect(within(dialog).getByText(title)).toBeTruthy();
    expect(within(dialog).getByText(confirmLabel)).toBeTruthy();
  });
});

describe("ApprovalRequestOutcome", () => {
  afterEach(cleanup);
  const renderOutcome = (request: Parameters<typeof ApprovalRequestOutcome>[0]["request"]) =>
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ApprovalRequestOutcome request={request} />
      </NextIntlClientProvider>,
    );
  const base = {
    options: REQUEST.options, status: "answered" as const, selectedOptionId: "combine", note: null,
    answeredByName: "Olive Owner", answeredAt: "2026-12-24T10:02:00.000Z", withdrawnAt: null, createdByName: "Marvin",
  };

  it("shows the answer, the person and the time, and the note only when there is one", () => {
    renderOutcome(base);
    const outcome = screen.getByTestId("approval-outcome");
    expect(outcome.textContent).toMatch(/^Combine · Olive Owner · 2026-12-24 \d\d:\d\d$/);
    expect(screen.queryByText("Note:")).toBeNull();
    cleanup();

    renderOutcome({ ...base, note: "Line one\nLine two" });
    expect(screen.getByText("Note:").parentElement?.textContent).toBe("Note: Line one\nLine two");
    expect(screen.getByText("Note:").parentElement?.className).toContain("whitespace-pre-wrap");
  });

  it("falls back to the stored answer ID and an unknown person", () => {
    renderOutcome({ ...base, selectedOptionId: "gone", answeredByName: null, answeredAt: null });
    expect(screen.getByTestId("approval-outcome").textContent).toBe("gone · Unknown person · ");
  });

  it("says who withdrew a request and when", () => {
    renderOutcome({ ...base, status: "withdrawn", selectedOptionId: null, withdrawnAt: "2026-12-24T09:00:00.000Z" });
    expect(screen.getByTestId("approval-outcome").textContent).toMatch(/^Marvin withdrew this request · 2026-12-24 \d\d:\d\d$/);
    cleanup();
    renderOutcome({ ...base, status: "withdrawn", selectedOptionId: null, withdrawnAt: null, createdByName: null });
    expect(screen.getByTestId("approval-outcome").textContent).toBe("Unknown agent withdrew this request · ");
  });
});
