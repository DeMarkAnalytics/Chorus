// @vitest-environment jsdom
//
// Whose name, badge and "Started by" line a comment shows when it is a review verdict.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";
import type { CommentWithOwner } from "@/services/comment.service";

const mocks = vi.hoisted(() => ({ page: vi.fn(), reply: vi.fn() }));
vi.mock("@/app/(dashboard)/projects/comment-actions", () => ({ createCommentAction: vi.fn(), deleteCommentAction: vi.fn() }));
vi.mock("@/lib/comment-reader", () => ({ getCommentPage: mocks.page }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {} }));
vi.mock("@/components/mention-editor", () => ({
  MentionEditor: ({ ref }: { ref?: React.Ref<unknown> }) => {
    React.useImperativeHandle(ref, () => ({ focus: () => {}, clear: () => {}, replyToAuthor: async (author: unknown) => mocks.reply(author) }));
    return <textarea />;
  },
}));
vi.mock("@/components/mention-renderer", () => ({ extractMentions: () => [], ContentWithMentions: ({ children }: { children: string }) => <p>{children}</p> }));
vi.mock("@/components/agent-presence", () => ({ MentionBadge: () => null }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { UnifiedComments } from "../unified-comments";

type Review = NonNullable<CommentWithOwner["review"]>;
const homer = { type: "agent", uuid: "a-homer", name: "Homer", owner: { uuid: "u-dana", name: "Dana" } };
const priya = { type: "user", uuid: "u-priya", name: "Priya" };

async function show(author: CommentWithOwner["author"], review: Partial<Review> | null = {}, [locale, messages]: readonly [string, typeof en] = ["en", en]) {
  const createdAt = new Date().toISOString();
  mocks.page.mockResolvedValue({ success: true, comments: [{
    uuid: "c1", targetType: "task", targetUuid: "t1", content: "the text", author, createdAt, updatedAt: createdAt,
    ...(review && { review: { verdict: "pass", relation: "independent", shownAsReviewer: false, ...review } }),
  }], nextCursor: null, hasMore: false, total: 1 });
  render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <UnifiedComments targetType="task" targetUuid="t1" currentUserUuid="u-priya" compact />
    </NextIntlClientProvider>,
  );
  const row = (await screen.findByText("the text")).closest<HTMLElement>(".border-b")!;
  return { row, badge: within(row).queryByTestId("review-badge")?.textContent, text: row.textContent ?? "" };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the author line of a review verdict", () => {
  it("names a self-review's sub-agent Reviewer, started by the author", async () => {
    const { row, badge, text } = await show(homer, { relation: "self", shownAsReviewer: true });
    expect(within(row).getByText("Reviewer")).toBeTruthy();
    expect(within(row).getByTestId("reviewer-avatar")).toBeTruthy();
    expect(badge).toBe("Self-review (fresh context)");
    expect(text).toContain("Started by Homer, the author");
    expect(text).toContain("Agent");
    expect(text).not.toContain("on behalf of");
  });

  it("names another agent's sub-agent Reviewer and calls it independent", async () => {
    const { row, badge, text } = await show(homer, { shownAsReviewer: true });
    expect(within(row).getByText("Reviewer")).toBeTruthy();
    expect(badge).toBe("Independent");
    expect(text).toContain("Started by Homer");
    expect(text).not.toContain("the author");
  });

  it("keeps the name and owner of an agent that was asked through Chorus", async () => {
    const { row, badge, text } = await show(homer);
    expect(within(row).getByText("Homer")).toBeTruthy();
    expect(within(row).queryByTestId("reviewer-avatar")).toBeNull();
    expect(badge).toBe("Independent");
    expect(text).toContain("on behalf of Dana");
    expect(text).not.toContain("Started by");
  });

  it("keeps the name of a person", async () => {
    const { row, badge, text } = await show(priya);
    expect(within(row).getByText("Priya")).toBeTruthy();
    expect(badge).toBe("Independent");
    expect(text).toContain("Human");
    expect(text).not.toContain("Started by");
  });

  it("shows no badge when the author of the work is unknown", async () => {
    const { row, badge, text } = await show(homer, { relation: "unknown", shownAsReviewer: true });
    expect(within(row).getByText("Reviewer")).toBeTruthy();
    expect(badge).toBeUndefined();
    expect(text).toContain("Started by Homer");
    expect(text).not.toContain("the author");
  });

  it("leaves a normal comment as it was", async () => {
    const { row, badge, text } = await show(homer, null);
    expect(within(row).getByText("Homer")).toBeTruthy();
    expect(badge).toBeUndefined();
    expect(text).toContain("on behalf of Dana");
  });

  it("still replies to the agent that posted the review", async () => {
    const { row } = await show(homer, { shownAsReviewer: true });
    fireEvent.keyDown(within(row).getByRole("button", { name: "Actions for comment by Homer" }), { key: "Enter" });
    fireEvent.click(await screen.findByText("Reply"));
    await vi.waitFor(() => expect(mocks.reply).toHaveBeenCalledWith({ type: "agent", uuid: "a-homer", name: "Homer" }));
  });

  it.each([["zh", zh], ["ja", ja], ["ko", ko]] as const)("is translated in %s", async (locale, messages) => {
    const { row, badge, text } = await show(homer, { relation: "self", shownAsReviewer: true }, [locale, messages as typeof en]);
    expect(within(row).getByText(messages.comments.reviewer)).toBeTruthy();
    expect(badge).toBe(messages.comments.selfReview);
    expect(text).toContain(messages.comments.startedByAuthor.replace("<b>{name}</b>", "Homer"));
  });
});
