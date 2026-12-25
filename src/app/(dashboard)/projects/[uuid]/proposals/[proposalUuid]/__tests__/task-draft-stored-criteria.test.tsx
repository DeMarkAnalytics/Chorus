// @vitest-environment jsdom
// A draft stored earlier can hold a criterion without text. The panel must still open, edit and save it.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockDesktopPanelViewport } from "@/__test-utils__/resizable-panel";

const save = vi.hoisted(() => vi.fn());
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("../actions", () => ({ updateTaskDraftAction: save, addTaskDraftAction: vi.fn(), removeTaskDraftAction: vi.fn() }));

import { TaskDraftDetailPanel } from "../task-draft-detail-panel";

let restore: () => void;
beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  restore = mockDesktopPanelViewport(640);
  save.mockReset().mockResolvedValue({ success: true });
});
afterEach(() => {
  cleanup();
  restore();
});

it.each([["missing", {}], ["numeric", { description: 5 }], ["null", null]])("saves a draft with a %s criterion and leaves that criterion out", async (_kind, broken) => {
  const draft = { uuid: "d1", title: "Draft", acceptanceCriteriaItems: [broken, { description: "works", required: false }] as never };
  const onSaved = vi.fn();
  render(<TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={onSaved} />);
  const user = userEvent.setup();

  await user.click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);
  await user.click(screen.getByRole("button", { name: /common\.save/ }));

  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(save).toHaveBeenCalledWith("p1", "d1", expect.objectContaining({ acceptanceCriteriaItems: [{ description: "works", required: false }] }));
});

it("does not send criteria when the only stored one has no text", async () => {
  const draft = { uuid: "d1", title: "Draft", acceptanceCriteriaItems: [{}] as never };
  render(<TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={vi.fn()} />);
  const user = userEvent.setup();

  await user.click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);
  await user.click(screen.getByRole("button", { name: /common\.save/ }));

  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][2]).not.toHaveProperty("acceptanceCriteriaItems");
});

it("saves a stored criterion whose required is not a boolean as required", async () => {
  const draft = { uuid: "d1", title: "Draft", acceptanceCriteriaItems: [{ description: "works", required: "no" }] as never };
  render(<TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={vi.fn()} />);
  const user = userEvent.setup();

  await user.click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);
  await user.click(screen.getByRole("button", { name: /common\.save/ }));

  await waitFor(() => expect(save).toHaveBeenCalled());
  expect(save.mock.calls[0][2].acceptanceCriteriaItems).toEqual([{ description: "works", required: true }]);
});

// Story points stored before the limits were checked: the server refuses the value when it is sent again.
it.each([
  ["leaves out story points that were not changed", 5000, undefined, {}],
  ["leaves out story points stored as text that were not changed", "5000", undefined, {}],
  ["sends story points that were changed", 5000, "8", { storyPoints: 8 }],
])("%s", async (_name, stored, typed, expected) => {
  const draft = { uuid: "d1", title: "Draft", storyPoints: stored as number, acceptanceCriteriaItems: [{ description: "works" }] };
  render(<TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={vi.fn()} />);
  const user = userEvent.setup();

  await user.click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);
  const title = screen.getByDisplayValue("Draft");
  await user.clear(title);
  await user.type(title, "Renamed");
  if (typed) {
    const points = screen.getByDisplayValue("5000");
    await user.clear(points);
    await user.type(points, typed);
  }
  await user.click(screen.getByRole("button", { name: /common\.save/ }));

  await waitFor(() => expect(save).toHaveBeenCalled());
  const { acceptanceCriteriaItems: _criteria, description: _description, priority: _priority, ...sent } = save.mock.calls[0][2];
  expect(sent).toEqual({ title: "Renamed", ...expected });
});
