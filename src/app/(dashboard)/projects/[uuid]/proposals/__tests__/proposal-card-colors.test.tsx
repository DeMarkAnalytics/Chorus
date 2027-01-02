// @vitest-environment jsdom
// A proposal card says its status with a round pill in the colors of that status, and what it contains with a gray tag.
import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mobile = vi.hoisted(() => ({ is: false }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mobile.is }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {}, useRealtimeEntityEvent: () => {} }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => [] }) }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: () => null }));
vi.mock("@/components/ui/agent-avatar", () => ({ AgentAvatar: () => null }));
vi.mock("@/lib/streamdown-plugins", () => ({ streamdownPluginsFor: () => ({}), streamdownControls: {} }));
vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({ getOpenQuestionTargetsAction: vi.fn(async () => ({ success: true, data: [] })) }));
vi.mock("../actions", () => ({ fetchProposalsAction: vi.fn(async () => ({ success: false })) }));

import { ProposalKanban } from "../proposal-kanban";

type Proposal = React.ComponentProps<typeof ProposalKanban>["proposals"][number];
const proposal = (status: string, over: Record<string, unknown> = {}) => ({
  uuid: `p-${status}`, title: `Proposal ${status}`, description: null, status, inputType: "idea",
  documentDrafts: [{ uuid: "d" }], taskDrafts: [{ uuid: "t" }], createdByType: "user", createdBy: { type: "user", uuid: "u", name: "U" }, createdAt: "2026-12-24T00:00:00Z", ...over,
}) as unknown as Proposal;
const show = (proposals: Proposal[]) => render(<NextIntlClientProvider locale="en" messages={en}><ProposalKanban projectUuid="x" proposals={proposals} /></NextIntlClientProvider>);
const cardOf = (title: string) => screen.getByRole("link", { name: title }).closest<HTMLElement>("[data-slot=card]")!;
const pillOf = (title: string) => cardOf(title).querySelector<HTMLElement>("[data-slot=badge]")!;

afterEach(() => {
  cleanup();
  mobile.is = false;
});

describe("proposal card", () => {
  it.each([
    ["draft", "Draft", ["bg-secondary", "text-muted-foreground", "border-border"]],
    ["pending", "Pending Review", ["bg-warning-surface", "text-warning-text", "border-warning-border"]],
    ["approved", "Approved", ["bg-success-surface", "text-success-text", "border-success-border"]],
    ["closed", "Closed", ["bg-status-closed-surface", "text-status-closed-text", "border-status-closed-border"]],
  ])("shows the status %s as a round pill with the surface, the text and the outline of its role", (status, word, roles) => {
    show([proposal(status)]);
    const pill = pillOf(`Proposal ${status}`);
    expect(pill.textContent).toBe(word);
    expect(pill).toHaveClass("rounded-full", "border", ...roles);
    // The outline is part of a state: nothing takes it away again.
    expect(pill).not.toHaveClass("border-0");
    expect(pill).not.toHaveClass("border-transparent");
  });

  it.each([
    ["Document + Tasks", { documentDrafts: [{}], taskDrafts: [{}] }],
    ["New Document", { documentDrafts: [{}], taskDrafts: [] }],
    ["Document Update", { documentDrafts: [{}, {}], taskDrafts: null }],
    ["Task Breakdown", { documentDrafts: null, taskDrafts: [{}] }],
  ])("shows the content \"%s\" as a gray tag with square corners, whatever the status", (word, drafts) => {
    show(["draft", "pending", "approved", "closed"].map((status) => proposal(status, drafts)));
    const tags = screen.getAllByText(word);
    expect(tags).toHaveLength(4);
    for (const tag of tags) {
      expect(tag).toHaveClass("rounded-sm", "bg-secondary", "text-muted-foreground");
      expect(tag).not.toHaveClass("rounded-full");
      expect(tag.className).not.toMatch(/\bborder/);
    }
  });

  it("puts the text of the chosen filter on the main color in its own role on a phone", () => {
    mobile.is = true;
    show([proposal("draft")]);
    const [all, draft] = screen.getAllByRole("button");
    expect(all).toHaveClass("bg-primary", "text-primary-foreground");
    expect(all.querySelector("span")).toHaveClass("text-primary-foreground");
    expect(draft).toHaveClass("bg-secondary", "text-muted-foreground", "hover:bg-accent");
  });
});
