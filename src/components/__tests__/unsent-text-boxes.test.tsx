// @vitest-environment jsdom
// The real comment box, chat box and chat window with the unsent-text warning.
import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { MentionEditorProps, MentionEditorRef } from "@/components/mention-editor";
import en from "../../../messages/en.json";

const mocks = vi.hoisted(() => ({ createComment: vi.fn(), authFetch: vi.fn(), setModalOpen: vi.fn(), push: vi.fn() }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.authFetch }));
vi.mock("@/lib/comment-reader", () => ({ getCommentPage: async () => ({ success: true, comments: [], total: 0, nextCursor: null, hasMore: false }) }));
vi.mock("@/app/(dashboard)/projects/comment-actions", () => ({ createCommentAction: mocks.createComment, deleteCommentAction: vi.fn() }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {} }));
vi.mock("@/components/ui/presence-indicator", () => ({ PresenceIndicator: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: () => null }));
vi.mock("@/components/mention-editor", () => ({
  MentionEditor: React.forwardRef<MentionEditorRef, MentionEditorProps>(function Editor({ value, onChange }, ref) {
    React.useImperativeHandle(ref, () => ({ focus: () => {}, clear: () => {}, replyToAuthor: async () => {} }));
    return <textarea aria-label="comment" value={value} onChange={(event) => onChange(event.target.value)} />;
  }),
}));
vi.mock("@/contexts/agent-presence-context", async (original) => ({
  ...await original<typeof import("@/contexts/agent-presence-context")>(),
  useAgentPresence: () => ({ modalOpen: true, setModalOpen: mocks.setModalOpen }),
}));
vi.mock("@/components/agent-presence/chat/daemon-chat", async () => {
  const { ConversationReplyBox } = await import("@/components/agent-presence/send-instruction-box");
  const { ChorusLink } = await import("@/components/chorus-link");
  return { DaemonChat: () => <><ConversationReplyBox sessionUuid="s1" originOnline /><ChorusLink href="/projects/p2">go</ChorusLink></> };
});

import { linkPush } from "@/__test-utils__/next-link";
import { ChorusLink } from "@/components/chorus-link";
import { AgentConnectionsModal } from "@/components/agent-presence/connections-modal";
import { UnifiedComments } from "@/components/unified-comments";
import { TurnBand } from "@/components/agent-presence/chat/turn-band";
import type { ExecutionView } from "@/components/agent-presence/types";
import { LinkWindowProvider, UnsentTextProvider } from "@/contexts/unsent-text-context";
import type { TurnWithMessagesView } from "@/services/daemon-session.service";

const app = (children: React.ReactNode) =>
  render(<NextIntlClientProvider locale="en" messages={en}><UnsentTextProvider>{children}</UnsentTextProvider></NextIntlClientProvider>);
const dialog = () => screen.queryByRole("alertdialog");
const link = () => screen.getByText("go");
const viewport = (mobile: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({
  matches: mobile && query === "(max-width: 639px)", media: query, addEventListener() {}, removeEventListener() {},
}));

beforeEach(() => {
  vi.clearAllMocks();
  viewport(false);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("comment box", () => {
  it("asks while a comment is typed or could not be sent, and not once it was sent", async () => {
    app(<><UnifiedComments targetType="task" targetUuid="t1" /><ChorusLink href="/projects/p2">go</ChorusLink></>);
    const box = screen.getByLabelText("comment");
    const send = box.closest("div")!.parentElement!.querySelector("button")!;
    fireEvent.change(box, { target: { value: "draft" } });
    mocks.createComment.mockResolvedValue({ success: false, error: "no" });
    fireEvent.click(send);
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(link());
    expect(dialog()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: en.unsentText.stay }));
    expect(box).toHaveValue("draft");

    const comment = { uuid: "c1", targetType: "task", targetUuid: "t1", content: "draft", author: { type: "user", uuid: "u", name: "U" }, createdAt: "2026-12-24T00:00:00Z", updatedAt: "2026-12-24T00:00:00Z" };
    mocks.createComment.mockResolvedValue({ success: true, comment });
    fireEvent.click(send);
    await waitFor(() => expect(box).toHaveValue(""));
    fireEvent.click(link());
    expect(dialog()).toBeNull();
    expect(linkPush).toHaveBeenCalledExactlyOnceWith("/projects/p2");
  });
});

describe.each([["desktop", false], ["phone", true]])("chat window on %s", (_name, mobile) => {
  const chatBox = () => screen.getByPlaceholderText(en.daemonChat.replyPlaceholder);

  it("closes when one of its links opens a page", () => {
    viewport(mobile);
    app(<AgentConnectionsModal />);
    fireEvent.click(link());
    expect(linkPush).toHaveBeenCalledOnce();
    expect(mocks.setModalOpen).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("asks for a typed message, stays open on Stay, and not once it was sent", async () => {
    viewport(mobile);
    mocks.authFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    app(<AgentConnectionsModal />);
    fireEvent.change(chatBox(), { target: { value: "draft" } });
    fireEvent.click(link());
    expect(dialog()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: en.unsentText.stay }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(chatBox()).toHaveValue("draft");
    expect(mocks.setModalOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: en.agentConnections.send }));
    await waitFor(() => expect(chatBox()).toHaveValue(""));
    fireEvent.click(link());
    expect(dialog()).toBeNull();
    expect(mocks.setModalOpen).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("work item links on a chat turn", () => {
  const execution = (entityUuid: string) => ({ entityType: "task", entityUuid, projectUuid: "p1" }) as unknown as ExecutionView;
  const turn = (seq: number, status: string) => ({
    uuid: `turn-${seq}`, seq, status, trigger: "task_assigned", promptText: null, usage: null, messages: [],
  }) as unknown as TurnWithMessagesView;

  it("close the chat like the links in its messages, on the turn and on a merged event", () => {
    const leave = vi.fn();
    app(
      <LinkWindowProvider onLeave={leave}>
        <TurnBand
          turn={turn(1, "ended")}
          agentName="A"
          linkedExecution={execution("t1")}
          mergedEvents={[{ turn: turn(2, "merged"), linkedExecution: execution("t2") }]}
        />
      </LinkWindowProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /merged 1 event/i }));
    screen.getAllByRole("link", { name: /Open task/i }).forEach((item) => fireEvent.click(item));
    expect(linkPush.mock.calls).toEqual([["/projects/p1/tasks/t1"], ["/projects/p1/tasks/t2"]]);
    expect(leave).toHaveBeenCalledTimes(2);
  });
});
