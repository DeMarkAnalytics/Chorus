// @vitest-environment jsdom
//
// The state pill of an idea on the panel: round, with the fill, the word and the outline of its state.
// This holds for the idea in the header and for each row of "Derived ideas".

import React from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ getIdea: vi.fn() }));

vi.mock("next/link", () => import("@/__test-utils__/next-link"));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../actions", () => ({
  getIdeaAction: (...args: unknown[]) => mocks.getIdea(...args),
  getProposalsForIdeaAction: async () => ({ success: true, data: [] }),
  getTasksForProposalAction: async () => ({ success: true, data: [] }),
  getTasksForIdeaAction: async () => ({ success: true, data: [] }),
  getTaskAction: async () => ({ success: false }),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/actions", () => ({
  updateIdeaAction: vi.fn(),
  deleteIdeaAction: vi.fn(),
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/elaboration-actions", () => ({
  getElaborationAction: async () => ({ success: false }),
  verifyElaborationAction: vi.fn(),
}));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => {}, useRealtimeEntityEvent: () => {} }));
vi.mock("../elaboration-view", () => ({ ElaborationView: () => <div /> }));
vi.mock("../proposal-view", () => ({ ProposalView: () => <div /> }));
vi.mock("../overview-timeline", () => ({ OverviewTimeline: () => <div /> }));
vi.mock("../reports-list", () => ({ ReportsList: () => <div /> }));
vi.mock("@/components/task-sets/sets-section", () => ({ SetsSection: () => <div /> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => <div /> }));
vi.mock("../task-list-view", () => ({ TaskListView: () => <div /> }));
vi.mock("../activity-comments-view", () => ({ ActivityCommentsView: () => <div /> }));
vi.mock("../document-panel", () => ({ DocumentPanel: () => <div /> }));
vi.mock("../move-idea-dialog", () => ({ MoveIdeaDialog: () => <div /> }));
vi.mock("../set-parent-dialog", () => ({ SetParentDialog: () => <div /> }));
vi.mock("../new-idea-dialog", () => ({ NewIdeaDialog: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel", () => ({ TaskDetailPanel: () => <div /> }));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/assign-idea-modal", () => ({ AssignIdeaModal: () => <div /> }));

// English text by key, so a missing key shows up as the key itself.
vi.mock("next-intl", async () => {
  const messages = (await import("../../../../../../../../messages/en.json")).default as Record<string, unknown>;
  const resolve = (namespace: string, key: string) => {
    const path = `${namespace ? `${namespace}.` : ""}${key}`;
    const value = path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);
    return typeof value === "string" ? value : path;
  };
  const cache = new Map<string, (key: string) => string>();
  return {
    useTranslations: (namespace = "") => {
      if (!cache.has(namespace)) cache.set(namespace, (key) => resolve(namespace, key));
      return cache.get(namespace)!;
    },
  };
});

(window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
  matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), onchange: null, dispatchEvent: vi.fn(),
});

import { statusColors } from "@/lib/status-colors";
import { ProjectAccessProvider } from "@/contexts/project-access-context";
import { IdeaDetailPanel } from "../idea-detail-panel";

const IDEA = "00000000-0000-4000-8000-000000000111";
const PROJECT = "00000000-0000-4000-8000-0000000000aa";
const STATES = ["todo", "in_progress", "human_conduct_required", "done"] as const;
const child = (derivedStatus: string, index: number) => ({
  uuid: `00000000-0000-4000-8000-00000000020${index}`, title: `Derived ${derivedStatus}`, status: "open", derivedStatus,
});
function theme(derivedStatus: string, children: ReturnType<typeof child>[]) {
  return {
    success: true as const,
    requireDesign: true,
    data: {
      uuid: IDEA, title: "Export", content: "body", status: "open", elaborationStatus: null, derivedStatus, badgeHint: null,
      assignee: null, createdAt: "2026-06-20T00:00:00.000Z", parent: null, parentUuid: null, children, descendantUuids: children.map((c) => c.uuid),
      isContainer: true, includesUi: null, includesUiSetByType: null,
    },
  };
}

vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));

const open = () => {
  window.history.replaceState(null, "", `/projects/${PROJECT}/dashboard?panel=${IDEA}&tab=overview`);
  render(
    <ProjectAccessProvider accessLevel="editor">
      <IdeaDetailPanel ideaUuid={IDEA} urlTab="overview" projectUuid={PROJECT} currentUserUuid="u" onClose={vi.fn()} />
    </ProjectAccessProvider>,
  );
};

// What a state pill must have, and what would take its outline away again.
function expectStatePill(pill: HTMLElement, state: string) {
  const { surface, text, outline } = statusColors("idea_group", state);
  const classes = pill.className.split(" ");
  expect(classes).toEqual(expect.arrayContaining(["rounded-full", "border", surface, text, outline]));
  expect(classes.filter((name) => /^border-(?:0|none|transparent)$/.test(name))).toEqual([]);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the state pill of an idea on the panel", () => {
  it("has the outline of its state on each row of Derived ideas", async () => {
    mocks.getIdea.mockResolvedValue(theme("in_progress", STATES.map(child)));
    open();

    for (const state of STATES) {
      const row = (await screen.findByText(`Derived ${state}`)).closest("button")!;
      const pill = row.querySelector<HTMLElement>('[data-slot="badge"]')!;
      expect(pill, state).not.toBeNull();
      expectStatePill(pill, state);
    }
    // Four different states give four different outlines.
    const outlines = STATES.map((state) => statusColors("idea_group", state).outline);
    expect(new Set(outlines).size).toBe(4);
  });

  it.each(STATES)("has the outline of its state in the header: %s", async (state) => {
    mocks.getIdea.mockResolvedValue(theme(state, []));
    open();

    const title = await screen.findByRole("heading", { name: "Export" });
    const pill = within(title.parentElement!).getAllByText(/.+/).find((node) => node.getAttribute("data-slot") === "badge")!;
    expectStatePill(pill, state);
  });
});
