// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";

const { assign, loadAgents, loadInstances, refresh } = vi.hoisted(() => ({ assign: vi.fn(), loadAgents: vi.fn(), loadInstances: vi.fn(), refresh: vi.fn() }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({ uuid: "project-one" }) }));
vi.mock("../[taskUuid]/actions", () => ({
  claimTaskAction: vi.fn(), claimTaskToAgentAction: assign, claimTaskToUserAction: vi.fn(), releaseTaskAction: vi.fn(),
  getDeveloperAgentsAction: loadAgents, getAgentInstancesAction: loadInstances,
}));
import { AssignTaskModal } from "../assign-task-modal";

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  loadAgents.mockResolvedValue({ agents: [{ uuid: "agent-one", name: "Builder", roles: ["developer_agent"], ownerUuid: "user-one" }, { uuid: "agent-two", name: "Tester", roles: ["developer_agent"], ownerUuid: "user-one" }], users: [] });
  loadInstances.mockResolvedValue({ canPin: true, instances: [], resolvedTarget: null });
  assign.mockResolvedValue({ success: true });
});
afterEach(cleanup);

it("uses the shared agent selector and submits the chosen agent without changing instance semantics", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<NextIntlClientProvider locale="en" messages={en}><AssignTaskModal task={{ uuid: "task-one", title: "Build feature", description: null, status: "open", assignee: null }} projectUuid="project-one" currentUserUuid="user-one" onClose={onClose} /></NextIntlClientProvider>);
  await user.click(await screen.findByText(en.assign.orAssignToAgent));
  expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();
  screen.getByRole("combobox", { name: en.tasks.selectAgent }).focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByRole("option", { name: "Builder" })).toBeInTheDocument();
  await user.keyboard("t{Enter}");
  await waitFor(() => expect(loadInstances).toHaveBeenCalledWith("agent-two", "project-one", "task-one"));
  expect(screen.getByRole("combobox", { name: en.tasks.selectAgent })).toHaveTextContent("Tester");
  await user.click(screen.getByRole("button", { name: "Assign" }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith("task-one", "agent-two", undefined));
  expect(onClose).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
});

const place = {
  connectionUuid: "connection-one", agentInstanceUuid: "instance-one", host: "laptop", cwd: "/work/chorus", effectiveStatus: "online",
};
it.each([
  ["shows the folder picker for an agent the user may manage", { canPin: true, instances: [place], resolvedTarget: null }, true],
  ["assigns another user's agent without a folder picker", { canPin: false, instances: [], resolvedTarget: null }, false],
])("%s", async (_name, answer, picker) => {
  const user = userEvent.setup();
  loadInstances.mockResolvedValue(answer);
  render(<NextIntlClientProvider locale="en" messages={en}><AssignTaskModal task={{ uuid: "task-one", title: "Build feature", description: null, status: "open", assignee: null }} projectUuid="project-one" currentUserUuid="user-one" onClose={vi.fn()} /></NextIntlClientProvider>);
  await user.click(await screen.findByText(en.assign.orAssignToAgent));
  screen.getByRole("combobox", { name: en.tasks.selectAgent }).focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("option", { name: "Tester" }));
  await waitFor(() => expect(screen.queryByText(en.assignInstance.loadingInstances)).toBeNull());
  expect(screen.queryAllByText(en.assignInstance.workingDirectory).length > 0).toBe(picker);
  expect(screen.queryByText(en.assignInstance.noInstances)).toBeNull();
  if (picker) return;
  await user.click(screen.getByRole("button", { name: "Assign" }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith("task-one", "agent-two", undefined));
});

const target = { actorUserUuid: "user-one", agentUuid: "agent-two", host: "laptop", cwd: "/work/idea", availability: "ready", promptPolicy: "none", connectionUuid: null, agentInstanceUuid: "instance-two" };
const texts = en.fixedCwdAnchor;
it.each([
  ["the idea's folder with a link", { source: "registered_instance" }, { link: { uuid: "idea-one", title: "Pinned idea", projectUuid: "project-two" } }, texts.ideaTitle, "/projects/project-two/dashboard?panel=idea-one"],
  ["the idea's folder without a link when the user can't open the idea", { source: "registered_instance" }, { link: null }, texts.ideaTitle, null],
  ["the project's fixed folder", { source: "project_fixed" }, undefined, texts.title, "/projects/project-one/dashboard?settings=agent-cwds"],
])("shows %s instead of the picker, and sends no instance", async (_name, source, followedIdea, title, href) => {
  const user = userEvent.setup();
  loadInstances.mockResolvedValue({ canPin: true, instances: [place], resolvedTarget: { ...target, ...source }, followedIdea });
  render(<NextIntlClientProvider locale="en" messages={en}><AssignTaskModal task={{ uuid: "task-one", title: "Build feature", description: null, status: "open", assignee: null }} projectUuid="project-one" currentUserUuid="user-one" onClose={vi.fn()} /></NextIntlClientProvider>);
  await user.click(await screen.findByText(en.assign.orAssignToAgent));
  screen.getByRole("combobox", { name: en.tasks.selectAgent }).focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("option", { name: "Tester" }));
  expect(await screen.findByRole("region", { name: title })).toHaveTextContent("/work/idea");
  expect(screen.queryByText(texts.ideaNote) !== null).toBe(!!followedIdea);
  expect(screen.queryByText("/work/chorus")).toBeNull();
  expect(screen.queryByText(en.assignInstance.pinNote)).toBeNull();
  expect(screen.queryAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(href ? [href] : []);
  await user.click(screen.getByRole("button", { name: "Assign" }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith("task-one", "agent-two", undefined));
});
