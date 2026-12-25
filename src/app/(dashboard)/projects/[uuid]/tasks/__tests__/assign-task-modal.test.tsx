// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";

const { assign, loadAgents, loadInstances, refresh, handoff, releaseWithReason, releaseAssigned, loadHandoffAgents } = vi.hoisted(() => ({
  assign: vi.fn(), loadAgents: vi.fn(), loadInstances: vi.fn(), refresh: vi.fn(),
  handoff: vi.fn(), releaseWithReason: vi.fn(), releaseAssigned: vi.fn(), loadHandoffAgents: vi.fn(),
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({ uuid: "project-one" }) }));
vi.mock("../[taskUuid]/actions", () => ({
  claimTaskAction: vi.fn(), claimTaskToAgentAction: assign, claimTaskToUserAction: vi.fn(), releaseTaskAction: releaseAssigned,
  getDeveloperAgentsAction: loadAgents, getAgentInstancesAction: loadInstances,
  getHandoffAgentsAction: loadHandoffAgents, handoffTaskAction: handoff, releaseInProgressTaskAction: releaseWithReason,
}));
import { formatCwd } from "@/lib/daemon-instance-format";
import { AssignTaskModal } from "../assign-task-modal";

const handoffAgents = [
  { uuid: "agent-ok", name: "Riker", limitState: "ok" },
  { uuid: "agent-slow", name: "Slowpoke", limitState: "slow" },
  { uuid: "agent-stop", name: "Stopped", limitState: "stop" },
];

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  loadAgents.mockResolvedValue({ agents: [{ uuid: "agent-one", name: "Builder", roles: ["developer_agent"], ownerUuid: "user-one" }, { uuid: "agent-two", name: "Tester", roles: ["developer_agent"], ownerUuid: "user-one" }], users: [] });
  loadInstances.mockResolvedValue({ canPin: true, instances: [], resolvedTarget: null });
  assign.mockResolvedValue({ success: true });
  loadHandoffAgents.mockResolvedValue({ agents: handoffAgents });
  handoff.mockResolvedValue({ success: true });
  releaseWithReason.mockResolvedValue({ success: true });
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

async function pickTester(user: ReturnType<typeof userEvent.setup>) {
  render(<NextIntlClientProvider locale="en" messages={en}><AssignTaskModal task={{ uuid: "task-one", title: "Build feature", description: null, status: "open", assignee: null }} projectUuid="project-one" currentUserUuid="user-one" onClose={vi.fn()} /></NextIntlClientProvider>);
  await user.click(await screen.findByText(en.assign.orAssignToAgent));
  screen.getByRole("combobox", { name: en.tasks.selectAgent }).focus();
  await user.keyboard("{Enter}");
  await user.click(await screen.findByRole("option", { name: "Tester" }));
}

const place = {
  connectionUuid: "connection-one", agentInstanceUuid: "instance-one", host: "laptop", cwd: "/work/chorus", effectiveStatus: "online",
};
it.each([
  ["shows the folder picker for an agent the user may manage", { canPin: true, instances: [place], resolvedTarget: null }, true],
  ["assigns another user's agent without a folder picker", { canPin: false, instances: [], resolvedTarget: null }, false],
])("%s", async (_name, answer, picker) => {
  const user = userEvent.setup();
  loadInstances.mockResolvedValue(answer);
  await pickTester(user);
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
  await pickTester(user);
  expect(await screen.findByRole("region", { name: title })).toHaveTextContent("/work/idea");
  expect(screen.queryByText(texts.ideaNote) !== null).toBe(!!followedIdea);
  expect(screen.queryByText("/work/chorus")).toBeNull();
  expect(screen.queryByText(en.assignInstance.pinNote)).toBeNull();
  expect(screen.queryAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(href ? [href] : []);
  await user.click(screen.getByRole("button", { name: "Assign" }));
  await waitFor(() => expect(assign).toHaveBeenCalledWith("task-one", "agent-two", undefined));
});

describe("an in-progress task", () => {
  const texts = en.handoff;
  const started = { uuid: "task-one", title: "Build feature", description: null, status: "in_progress", assignee: { type: "agent", uuid: "agent-zero", name: "Homer" } };
  const dialog = (task = started, onClose = vi.fn()) =>
    <NextIntlClientProvider locale="en" messages={en}><AssignTaskModal task={task} projectUuid="project-one" currentUserUuid="user-one" onClose={onClose} /></NextIntlClientProvider>;
  const reasonField = () => screen.getByRole("textbox", { name: texts.reason });
  const submit = (name: string = texts.handOff) => screen.getByRole("button", { name });
  async function openAgents(user: ReturnType<typeof userEvent.setup>) {
    (await screen.findByRole("combobox", { name: en.tasks.selectAgent })).focus();
    await user.keyboard("{Enter}");
    return screen.findAllByRole("option");
  }
  async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
    const options = await openAgents(user);
    await user.click(options.find((option) => option.textContent?.includes(name))!);
  }

  it("offers only a hand-off and a release, with one required reason", async () => {
    render(dialog());

    expect(await screen.findByRole("radio", { name: texts.toAgent })).toBeChecked();
    expect(screen.getByRole("heading", { name: texts.title })).toBeInTheDocument();
    expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("value"))).toEqual(["agent", "release"]);
    expect(screen.getByRole("radio", { name: texts.release })).toBeInTheDocument();
    for (const gone of [en.assign.assignToMyself, en.assign.orAssignToAgent, en.assign.orAssignToUser, en.assign.releaseAssignee, en.tasks.assignTask]) {
      expect(screen.queryByText(gone)).toBeNull();
    }
    expect(screen.getByText(`${en.common.currentAssignee}:`, { exact: false })).toHaveTextContent("Homer");
    expect(reasonField()).toBeRequired();
    expect(reasonField()).toHaveAttribute("maxlength", "1000");
    expect(loadHandoffAgents).toHaveBeenCalledWith("task-one");
    expect(loadAgents).not.toHaveBeenCalled();
    expect(submit()).toBeDisabled();
  });

  it("lists an agent at its stop with the explanation but doesn't let it be picked, and marks a slow agent", async () => {
    const user = userEvent.setup();
    render(dialog());

    const options = await openAgents(user);
    // Each row starts with the avatar's initial.
    expect(options.map((option) => option.textContent)).toEqual(["RRiker", `SSlowpoke${texts.agentAtSlow}`, `SStopped${texts.agentAtStop}`]);
    expect(options.map((option) => option.getAttribute("aria-disabled"))).toEqual([null, null, "true"]);
    expect(options[2]).toHaveAccessibleDescription(texts.agentAtStop);
    // Neither a percentage nor a reset time is shown.
    expect(document.body.textContent).not.toMatch(/%|\d{1,2}:\d{2}/);

    await user.click(options[1]);
    expect(await screen.findByText(texts.slowNote.replace("{agent}", "Slowpoke"))).toBeInTheDocument();
    await user.type(reasonField(), "Homer is out of budget");
    await user.click(submit());
    await waitFor(() => expect(handoff).toHaveBeenCalledWith("task-one", "agent-slow", "Homer is out of budget", undefined));
  });

  it("needs an agent and a reason to hand off, and only a reason to release", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(dialog(started, onClose));

    await pick(user, "Riker");
    expect(submit()).toBeDisabled();
    await user.type(reasonField(), "   ");
    expect(submit()).toBeDisabled();

    await user.click(screen.getByRole("radio", { name: texts.release }));
    expect(submit(en.common.release)).toBeDisabled();
    expect(reasonField()).toHaveAttribute("placeholder", texts.reasonPlaceholderRelease);
    expect(screen.getByText(texts.reasonHelpRelease)).toBeInTheDocument();
    await user.type(reasonField(), "Nobody is free");
    await user.click(submit(en.common.release));

    await waitFor(() => expect(releaseWithReason).toHaveBeenCalledWith("task-one", "   Nobody is free"));
    expect(handoff).not.toHaveBeenCalled();
    expect(releaseAssigned).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("hands off at the folder the user picked", async () => {
    const user = userEvent.setup();
    loadInstances.mockResolvedValue({ canPin: true, instances: [place], resolvedTarget: null });
    render(dialog());

    await pick(user, "Riker");
    await waitFor(() => expect(loadInstances).toHaveBeenCalledWith("agent-ok", "project-one", "task-one"));
    await user.click(await screen.findByRole("radio", { name: "/work/chorus" }));
    await user.type(reasonField(), "Homer is out of budget");
    await user.click(submit(texts.handOffAt.replace("{path}", formatCwd("/work/chorus").label)));

    await waitFor(() => expect(handoff).toHaveBeenCalledWith("task-one", "agent-ok", "Homer is out of budget", "instance-one"));
  });

  it.each([
    ["the agent reached its limit", { success: false, error: "server text", code: "AGENT_AT_PLAN_LIMIT" }, texts.errorAtLimit.replace("{agent}", "Riker")],
    ["the task is no longer in progress", { success: false, error: "server text", code: "TASK_NOT_IN_PROGRESS" }, texts.errorNotInProgress],
    ["the agent may not work on the task", { success: false, error: "Assignee does not have access to this project", code: "FORBIDDEN" }, texts.errorForbidden.replace("{agent}", "Riker")],
    ["the task or the agent is gone", { success: false, error: "Agent not found", code: "NOT_FOUND" }, texts.errorNotFound],
    ["the chosen working directory is gone", { success: false, error: "Agent instance not found", code: "NOT_FOUND" }, texts.errorNotFound],
    ["the viewer can no longer edit the project", { success: false, error: "Insufficient project access", code: "NO_ACCESS" }, texts.errorNoAccess],
    ["the server gives a reason the dialog has no words for", { success: false, error: "The server's own words", code: "SOMETHING_NEW" }, "The server's own words"],
    ["the server fails without a code", { success: false, error: "Failed to hand off task" }, texts.handOffFailed],
    ["the server gives no reason", { success: false }, texts.handOffFailed],
  ])("stays open with the reason when %s, and says why", async (_name, answer, message) => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    handoff.mockResolvedValue(answer);
    render(dialog(started, onClose));

    await pick(user, "Riker");
    await user.type(reasonField(), "Homer is out of budget");
    await user.click(submit());

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(reasonField()).toHaveValue("Homer is out of budget");
    expect(onClose).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("says so when the call itself fails, for a release too", async () => {
    const user = userEvent.setup();
    releaseWithReason.mockRejectedValue(new Error("network"));
    render(dialog());

    await user.click(await screen.findByRole("radio", { name: texts.release }));
    await user.type(reasonField(), "Nobody is free");
    await user.click(submit(en.common.release));

    expect(await screen.findByRole("alert")).toHaveTextContent(texts.releaseFailed);
    expect(reasonField()).toHaveValue("Nobody is free");
    expect(submit(en.common.release)).toBeEnabled();

    // The refusal was about the release, so it goes when the user turns to a hand-off.
    await user.click(screen.getByRole("radio", { name: texts.toAgent }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reasonField()).toHaveValue("Nobody is free");
  });

  it("drops a refusal when the user picks another agent, and shows the chosen agent by name only", async () => {
    const user = userEvent.setup();
    handoff.mockResolvedValue({ success: false, error: "server text", code: "SAME_ASSIGNEE" });
    render(dialog());

    await pick(user, "Riker");
    await user.type(reasonField(), "Homer is out of budget");
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent(texts.errorSameAssignee.replace("{agent}", "Riker"));

    await pick(user, "Slowpoke");
    expect(screen.queryByRole("alert")).toBeNull();
    const trigger = screen.getByRole("combobox", { name: en.tasks.selectAgent });
    expect(trigger.className).toContain("[&_[data-slot=agent-select-description]]:hidden");
    expect(trigger.querySelector("[data-slot=agent-select-description]")).toHaveTextContent(texts.agentAtSlow);
  });

  it("shows the reason field with the options, not before the agents are read", async () => {
    let answer: (value: { agents: typeof handoffAgents }) => void = () => {};
    loadHandoffAgents.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(dialog());

    expect(await screen.findByRole("heading", { name: texts.title })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    answer({ agents: handoffAgents });
    expect(await screen.findByRole("textbox", { name: texts.reason })).toBeInTheDocument();
  });

  it("reads the agents again after a plan-limit refusal, and drops the agent that is now at its stop", async () => {
    const user = userEvent.setup();
    handoff.mockResolvedValue({ success: false, error: "server text", code: "AGENT_AT_PLAN_LIMIT" });
    render(dialog());

    await pick(user, "Riker");
    await user.type(reasonField(), "Homer is out of budget");
    loadHandoffAgents.mockResolvedValue({ agents: [{ ...handoffAgents[0], limitState: "stop" }, ...handoffAgents.slice(1)] });
    await user.click(submit());

    await waitFor(() => expect(loadHandoffAgents).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("combobox", { name: en.tasks.selectAgent })).toHaveTextContent(en.tasks.selectAgent));
    expect(submit()).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(texts.errorAtLimit.replace("{agent}", "Riker"));
    expect((await openAgents(user)).map((option) => option.getAttribute("aria-disabled"))).toEqual(["true", null, "true"]);
  });

  it("keeps the hand-off dialog when the task changes under it", async () => {
    const { rerender } = render(dialog());
    expect(await screen.findByRole("radio", { name: texts.toAgent })).toBeInTheDocument();

    rerender(dialog({ ...started, status: "assigned" }));

    expect(screen.getByRole("heading", { name: texts.title })).toBeInTheDocument();
    expect(reasonField()).toBeInTheDocument();
  });

  it("says when no other agent can take the task", async () => {
    const user = userEvent.setup();
    loadHandoffAgents.mockResolvedValue({ agents: [] });
    render(dialog());

    (await screen.findByRole("combobox", { name: en.tasks.selectAgent })).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByText(texts.noAgents)).toBeInTheDocument();
  });
});

it.each(["open", "assigned", "to_verify"])("keeps the assign dialog for a task that is %s", async (status) => {
  const assignee = status === "open" ? null : { type: "agent", uuid: "agent-one", name: "Builder" };
  render(<NextIntlClientProvider locale="en" messages={en}><AssignTaskModal task={{ uuid: "task-one", title: "Build feature", description: null, status, assignee }} projectUuid="project-one" currentUserUuid="user-one" onClose={vi.fn()} /></NextIntlClientProvider>);

  expect(await screen.findByRole("radio", { name: en.assign.assignToMyself })).toBeChecked();
  expect(screen.getByRole("heading", { name: en.tasks.assignTask })).toBeInTheDocument();
  expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("value")))
    .toEqual(["self", "agent", "user", ...(assignee ? ["release"] : [])]);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText(en.handoff.toAgent)).toBeNull();
  expect(loadAgents).toHaveBeenCalledOnce();
  expect(loadHandoffAgents).not.toHaveBeenCalled();
});
