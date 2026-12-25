// @vitest-environment jsdom
//
// The source ideas card opens an idea in the detail panel. The panel's edit form starts from the idea it
// is given, so the card has to give it the idea as it is after a save refreshed the page.
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
// The card saves "Includes UI" and reloads the page for the panel; neither is used here.
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../../ideas/actions", () => ({ updateIdeaAction: vi.fn() }));
vi.mock("../../../ideas/idea-detail-panel", () => ({
  IdeaDetailPanel: ({ idea, onClose }: { idea: { content: string | null }; onClose: () => void }) => (
    <button type="button" data-testid="panel" onClick={onClose}>{idea.content}</button>
  ),
}));

import { SourceIdeasCard } from "../source-ideas-card";

const idea = (uuid: string, content: string) => ({
  uuid, title: `Idea ${uuid}`, content, status: "open", assignee: null, createdAt: "2026-12-01T00:00:00.000Z",
  includesUi: null, includesUiSetByType: null, canSetUiMark: false,
});
const card = (ideas: ReturnType<typeof idea>[]) => <SourceIdeasCard ideas={ideas} projectUuid="project-1" currentUserUuid="user-1" requireDesign={false} />;

describe("SourceIdeasCard", () => {
  it("shows nothing without ideas", () => {
    expect(render(card([])).container.innerHTML).toBe("");
  });

  it("gives the open panel the idea as it is after the list was refreshed", () => {
    const view = render(card([idea("a", "Loaded"), idea("b", "Other")]));
    expect(screen.queryByTestId("panel")).toBeNull();

    fireEvent.click(screen.getByText("Idea a"));
    expect(screen.getByTestId("panel").textContent).toBe("Loaded");

    view.rerender(card([idea("a", "Saved"), idea("b", "Other")]));
    expect(screen.getByTestId("panel").textContent).toBe("Saved");

    fireEvent.click(screen.getByTestId("panel"));
    expect(screen.queryByTestId("panel")).toBeNull();
  });

  it("closes the panel when its idea left the list", () => {
    const view = render(card([idea("a", "Loaded")]));
    fireEvent.click(screen.getByText("Idea a"));

    view.rerender(card([idea("b", "Other")]));
    expect(screen.queryByTestId("panel")).toBeNull();
  });
});
