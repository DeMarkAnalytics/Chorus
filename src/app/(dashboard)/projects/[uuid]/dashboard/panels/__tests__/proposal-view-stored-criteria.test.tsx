// @vitest-environment jsdom
// Stored criteria are unchecked JSON. A draft with a broken one must still open on the overview page.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("../actions", () => ({ getProposalsForIdeaAction: vi.fn(), getTasksForProposalAction: vi.fn(async () => ({ success: true, data: [] })) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: vi.fn(), useRealtimeEntityEvent: vi.fn(), useRealtimeEvent: vi.fn() }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence: () => [] }), injectPresence: vi.fn() }));
vi.mock("@/components/task-dag", () => ({ TaskDag: () => null }));

import { ProposalView } from "../proposal-view";

afterEach(cleanup);

it.each([
  ["a list with broken items", [null, {}, { description: "works" }], true],
  ["text instead of a list", "works", false],
])("opens a draft whose stored criteria are %s", async (_kind, items, shown) => {
  const proposal = {
    uuid: "p1", title: "Plan", description: null, status: "draft", documentDrafts: null, createdAt: "2026-01-01T00:00:00Z",
    taskDrafts: [{ uuid: "d1", title: "Build it", description: "The details", acceptanceCriteriaItems: items as never }],
  };
  render(<ProposalView idea={{ uuid: "i1" } as never} projectUuid="project" initialProposals={[proposal]} />);

  await userEvent.setup().click(screen.getByRole("button", { name: /Build it/ }));

  expect(screen.getByText("The details")).toBeDefined();
  expect(screen.queryAllByText("works")).toHaveLength(shown ? 1 : 0);
});
