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
