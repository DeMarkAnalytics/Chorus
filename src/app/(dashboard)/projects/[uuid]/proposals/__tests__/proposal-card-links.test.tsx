// @vitest-environment jsdom
// The proposal card and a Chorus link in its description are two separate links.
import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {}, useRealtimeEntityEvent: () => {} }));
const presence = vi.hoisted(() => ({ agents: [] as { agentUuid: string; agentName: string; action: "view" }[] }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => presence.agents }) }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: () => null }));
vi.mock("@/components/ui/agent-avatar", () => ({ AgentAvatar: () => null }));
vi.mock("@/lib/streamdown-plugins", () => ({ streamdownPluginsFor: () => ({}), streamdownControls: {} }));
vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({ getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })) }));
vi.mock("../actions", () => ({ fetchProposalsAction: vi.fn(async () => ({ success: false })) }));

import { linkPush } from "@/__test-utils__/next-link";
import { ProposalKanban } from "../proposal-kanban";

afterEach(cleanup);

function renderCard() {
  const proposal = {
    uuid: "p1", title: "A proposal", description: "See [the task](/projects/x/tasks?panel=t1)", status: "pending", inputType: "idea",
    documentDrafts: null, taskDrafts: null, createdByType: "user", createdBy: { type: "user", uuid: "u", name: "U" }, createdAt: "2026-12-24T00:00:00Z",
  } as unknown as React.ComponentProps<typeof ProposalKanban>["proposals"][number];
  return render(
    <NextIntlClientProvider locale="en" messages={en}><ProposalKanban projectUuid="x" proposals={[proposal]} /></NextIntlClientProvider>,
  );
}

it("opens the proposal from its title and the linked page from its description", () => {
  presence.agents = [{ agentUuid: "a", agentName: "Riker", action: "view" }];
  const { container } = renderCard();
  expect(container.querySelector("a a, a button")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "the task" }));
  fireEvent.click(screen.getByRole("link", { name: "A proposal" }));
  expect(linkPush.mock.calls).toEqual([["/projects/x/tasks?panel=t1"], ["/projects/x/proposals/p1"]]);
  // The badge sits on the card's top edge, outside the link: it lets the click through to the link behind it.
  const present = screen.getByText("Riker").closest("[data-agent-present]");
  const title = screen.getByRole("link", { name: "A proposal" });
  expect(present).toContainElement(title);
  expect(screen.getByText("Riker").closest(".pointer-events-none")).not.toBeNull();
  // The avatar would paint above the link too.
  expect(screen.getByText("U").closest(".pointer-events-none")).not.toBeNull();
  expect(title).toHaveClass("after:inset-0", "in-data-agent-present:after:-top-2.5");
  expect(title.closest(".relative")).toBe(present);
});

it("does not reach above the card when no agent is there", () => {
  presence.agents = [];
  expect(renderCard().container.querySelector("[data-agent-present]")).toBeNull();
});
