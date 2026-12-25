// @vitest-environment jsdom
// A draft stored earlier can hold a criterion without text. The panel must still open, edit and save it.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockDesktopPanelViewport } from "@/__test-utils__/resizable-panel";

const save = vi.hoisted(() => vi.fn());
const add = vi.hoisted(() => vi.fn());
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("../actions", () => ({ updateTaskDraftAction: save, addTaskDraftAction: add, removeTaskDraftAction: vi.fn() }));

import { TASK_STORY_POINTS_MAX, TASK_STORY_POINTS_MIN } from "@/lib/task-story-points";
import { TaskDraftDetailPanel } from "../task-draft-detail-panel";

let restore: () => void;
beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  restore = mockDesktopPanelViewport(640);
  save.mockReset().mockResolvedValue({ success: true });
  add.mockReset().mockResolvedValue({ success: true });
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

// A field that was not changed is not sent. Story points stored before the limits were checked would be refused,
// and a description stays exactly as it is stored. A server action drops an undefined value, so only null reaches
// the server as "no value".
const points = "proposals.taskStoryPoints";
const text = "proposals.taskDescription";
it.each<[string, object, string, string | undefined, object]>([
  ["leaves out story points that were not changed", { storyPoints: 5000 }, points, undefined, {}],
  ["leaves out story points stored as text that were not changed", { storyPoints: "5000" }, points, undefined, {}],
  ["sends story points that were changed", { storyPoints: 5000 }, points, "8", { storyPoints: 8 }],
  ["sends null for story points that were cleared", { storyPoints: 5000 }, points, "", { storyPoints: null }],
  ["sends null for story points stored as text that were cleared", { storyPoints: "5000" }, points, "", { storyPoints: null }],
  ["leaves out a description that was not changed", { description: " stored text\n" }, text, undefined, {}],
  ["sends a changed description without the spaces around it", { description: "stored text" }, text, "  new text ", { description: "new text" }],
  ["sends null for a description that was cleared", { description: "stored text" }, text, "", { description: null }],
  ["sends null for a description that was replaced by spaces", { description: "stored text" }, text, "   ", { description: null }],
])("%s", async (_name, stored, field, typed, expected) => {
  const draft = { uuid: "d1", title: "Draft", ...stored, acceptanceCriteriaItems: [{ description: "works" }] };
  render(<TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={vi.fn()} />);
  const user = userEvent.setup();

  await user.click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);
  const title = screen.getByDisplayValue("Draft");
  await user.clear(title);
  await user.type(title, "Renamed");
  if (typed !== undefined) {
    await user.clear(screen.getByLabelText(field));
    if (typed) await user.type(screen.getByLabelText(field), typed);
  }
  await user.click(screen.getByRole("button", { name: /common\.save/ }));

  await waitFor(() => expect(save).toHaveBeenCalled());
  const { acceptanceCriteriaItems: _criteria, priority: _priority, ...sent } = save.mock.calls[0][2];
  expect(sent).toEqual({ title: "Renamed", ...expected });
});

it("compares with the values the form loaded, not with a draft that changed while the form was open", async () => {
  const draft = { uuid: "d1", title: "Draft", description: "stored text", storyPoints: 3, acceptanceCriteriaItems: [{ description: "works" }] };
  const panel = (shown: typeof draft) => <TaskDraftDetailPanel taskDraft={shown} allTaskDrafts={[shown]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={vi.fn()} />;
  const { rerender } = render(panel(draft));
  const user = userEvent.setup();

  await user.click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);
  rerender(panel({ ...draft, description: "changed by someone else", storyPoints: 8 }));
  await user.click(screen.getByRole("button", { name: /common\.save/ }));

  await waitFor(() => expect(save).toHaveBeenCalled());
  const { acceptanceCriteriaItems: _criteria, priority: _priority, ...sent } = save.mock.calls[0][2];
  expect(sent).toEqual({ title: "Draft" });
});

it("hands the drafts that the save answered to its owner", async () => {
  const draft = { uuid: "d1", title: "Draft", acceptanceCriteriaItems: [{ description: "works" }] };
  const stored = { taskDrafts: [{ ...draft, title: "Stored" }], documentDrafts: [] };
  save.mockResolvedValue({ success: true, proposal: stored });
  const onSaved = vi.fn();
  render(<TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={onSaved} />);
  const user = userEvent.setup();

  await user.click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);
  await user.click(screen.getByRole("button", { name: /common\.save/ }));

  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(stored));
});

it.each([
  ["leaves story points out of a new draft whose field is empty", "proposals.taskStoryPoints", "", {}],
  ["sends the story points of a new draft", "proposals.taskStoryPoints", "2.5", { storyPoints: 2.5 }],
  ["leaves the description out of a new draft whose field holds only spaces", "proposals.taskDescription", "   ", {}],
  ["sends the description of a new draft without the spaces around it", "proposals.taskDescription", " why ", { description: "why" }],
])("%s", async (_name, field, typed, expected) => {
  render(<TaskDraftDetailPanel taskDraft={null} allTaskDrafts={[]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={vi.fn()} />);
  const user = userEvent.setup();

  await user.type(screen.getByLabelText(/proposals\.taskTitle/), "New");
  if (typed) await user.type(screen.getByLabelText(field), typed);
  await user.click(screen.getByRole("button", { name: /common\.create/ }));

  await waitFor(() => expect(add).toHaveBeenCalled());
  const { priority: _priority, ...sent } = add.mock.calls[0][1];
  expect(sent).toEqual({ title: "New", ...expected });
});

it("limits the story points field to the shared range", async () => {
  const draft = { uuid: "d1", title: "Draft", storyPoints: 3, acceptanceCriteriaItems: [{ description: "works" }] };
  render(<TaskDraftDetailPanel taskDraft={draft} allTaskDrafts={[draft]} proposalUuid="p1" canEdit onClose={vi.fn()} onSaved={vi.fn()} />);
  await userEvent.setup().click(screen.getAllByRole("button", { name: /common\.edit/ })[0]);

  const points = screen.getByLabelText("proposals.taskStoryPoints");
  expect([points.getAttribute("min"), points.getAttribute("max")]).toEqual([String(TASK_STORY_POINTS_MIN), String(TASK_STORY_POINTS_MAX)]);
});
