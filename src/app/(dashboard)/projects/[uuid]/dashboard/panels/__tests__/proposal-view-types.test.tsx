// @vitest-environment jsdom
// The proposal tab of the idea panel: a document shows its type as a gray square tag with the icon of the type,
// and a task shows its status as a pill with the word of that status.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";
import { TYPE_TAG } from "@/lib/type-tag";
import { statusPill } from "@/lib/status-colors";

const server = vi.hoisted(() => ({ tasks: [] as { uuid: string; title: string; status: string }[] }));
vi.mock("../actions", () => ({
  getProposalsForIdeaAction: vi.fn(),
  getTasksForProposalAction: vi.fn(async () => ({ success: true, data: server.tasks })),
}));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: vi.fn(), useRealtimeEntityEvent: vi.fn(), useRealtimeEvent: vi.fn() }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => [] }), injectPresence: vi.fn() }));
vi.mock("@/components/task-dag", () => ({ TaskDag: () => null }));
vi.mock("next/link", () => import("@/__test-utils__/next-link"));

import { ProposalView } from "../proposal-view";

const STATUSES = ["open", "assigned", "in_progress", "to_verify", "done", "closed"];
const proposal = (status: string) => ({
  uuid: "p1", title: "Plan", description: null, status, createdAt: "2026-01-01T00:00:00Z",
  documentDrafts: [
    { uuid: "d1", title: "What it is for", type: "prd", content: "Text" },
    { uuid: "d2", title: "The screens", type: "design", content: "Text" },
    { uuid: "d3", title: "A memo", type: "memo", content: "Text" },
  ],
  taskDrafts: STATUSES.map((taskStatus) => ({ uuid: `draft-${taskStatus}`, title: `Task ${taskStatus}` })),
});
const open = (status: string) =>
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ProposalView idea={{ uuid: "i1" } as never} projectUuid="project" initialProposals={[proposal(status)]} />
    </NextIntlClientProvider>,
  );
const row = (title: string) => screen.getByText(title).closest("button") as HTMLElement;

beforeEach(() => {
  server.tasks = STATUSES.map((status) => ({ uuid: `task-${status}`, title: `Task ${status}`, status }));
});
afterEach(cleanup);

describe("document types", () => {
  it.each([
    ["What it is for", "PRD", "lucide-clipboard-list"],
    ["The screens", "Design", "lucide-palette"],
    // A type that the list does not know is "Other", with the plain file icon.
    ["A memo", "Other", "lucide-file"],
  ])("shows the type of '%s' as the gray square tag '%s' with its icon", (title, word, icon) => {
    open("draft");

    const tag = within(row(title)).getByText(word);
    expect(tag.getAttribute("data-slot")).toBe("badge");
    const classes = tag.className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(TYPE_TAG.split(" ")));
    // A square tag, not the pill of a state, and the usual font of the page.
    expect(classes.filter((name) => name === "rounded-full" || name === "font-mono")).toEqual([]);
    const icons = [...tag.querySelectorAll("svg")];
    expect(icons).toHaveLength(1);
    expect(icons[0].classList.contains(icon)).toBe(true);
    expect(icons[0].getAttribute("aria-hidden")).toBe("true");
  });
});

describe("task statuses", () => {
  it("names each status with its own word and color, and 'Closed' for a closed task", async () => {
    open("approved");

    const pill = async (status: string) => {
      const link = (await screen.findByText(`Task ${status}`)).closest("[role=button], a, button") as HTMLElement;
      return link.querySelector(".rounded-full.border.px-1\\.5");
    };
    // The pills appear once the tasks of the approved proposal have arrived.
    await screen.findByText(en.status.closed);
    const words: Record<string, string | null> = {};
    for (const status of STATUSES) {
      const found = await pill(status);
      words[status] = found?.textContent ?? null;
      if (found) expect(found.className.split(" ")).toEqual(expect.arrayContaining(statusPill("task", status).split(" ")));
    }
    expect(words).toEqual({
      open: null, assigned: null, in_progress: en.status.inProgress, to_verify: en.status.toVerify, done: en.status.done, closed: en.status.closed,
    });
    expect(en.status.closed).toBe("Closed");
    expect(screen.getAllByText(en.status.done)).toHaveLength(1);
  });

  it("shows no status on a draft that is not a task yet", () => {
    open("draft");
    for (const status of STATUSES) expect(row(`Task ${status}`).querySelector(".rounded-full.border.px-1\\.5")).toBeNull();
  });
});
