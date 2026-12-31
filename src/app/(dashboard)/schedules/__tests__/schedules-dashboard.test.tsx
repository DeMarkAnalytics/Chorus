// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthProvider } from "@/contexts/auth-context";
import { authFetch } from "@/lib/auth-client";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import SchedulesPage from "../page";
import type { ScheduleDto, ScheduleOptions } from "../schedule-types";
import { SCHEDULES_VIEW_MODE_KEY, SchedulesDashboard } from "../schedules-dashboard";

vi.mock("@/lib/auth-client", () => ({
  authFetch: vi.fn(),
  purgeDeadSession: vi.fn(),
  resyncRefreshTokenFromStore: vi.fn(),
}));
vi.mock("@/hooks/use-progress-router", () => {
  const router = { push: vi.fn() };
  return { useRouter: () => router };
});

const project = { uuid: "reports", name: "Reporting", canEdit: true };
const otherProject = { uuid: "operations", name: "Operations", canEdit: true };
const agent = { uuid: "ada", name: "Ada" };
const otherAgent = { uuid: "bea", name: "Bea" };
const upcoming = [
  "2026-12-06T13:00:00.000Z", "2026-12-06T22:00:00.000Z", "2026-12-07T13:00:00.000Z",
  "2026-12-07T22:00:00.000Z", "2026-12-08T13:00:00.000Z",
];
const report: ScheduleDto = {
  uuid: "daily-report",
  projectUuid: project.uuid,
  name: "Daily report",
  cron: "0 6,15 * * *",
  timezone: "America/Phoenix",
  assigneeUuid: agent.uuid,
  enabled: true,
  isDeploy: true,
  nextRunAt: upcoming[0],
  lastRunAt: "2026-12-05T22:00:00.000Z",
  lastRunOutcome: "created",
  lastTaskUuid: "report-task",
  template: { title: "Report {{date}}", description: "    Keep this Markdown indentation. ", acceptanceCriteriaItems: [{ description: "Report published", required: true }] },
};
const audit: ScheduleDto = {
  ...report,
  uuid: "daily-audit",
  projectUuid: otherProject.uuid,
  assigneeUuid: otherAgent.uuid,
  name: "Daily audit",
  cron: "0 8 */1 * MON",
  enabled: false,
  isDeploy: false,
  nextRunAt: null,
  lastRunAt: null,
  lastRunOutcome: null,
  lastTaskUuid: null,
};

function success(data: unknown) {
  return Response.json({ success: true, data });
}

function renderLocalized(children = <SchedulesDashboard checkingAccess={false} />) {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {children}
    </NextIntlClientProvider>,
  );
}

/** The options of someone who may change every, some or none of the schedules. */
function mockEditRights(...editable: { uuid: string }[]) {
  const request = mockSchedules();
  const base = request.getMockImplementation()!;
  const projects = [project, otherProject].map((item) => ({ ...item, canEdit: editable.some(({ uuid }) => uuid === item.uuid) }));
  return request.mockImplementation(async (path, init) => path === "/api/schedules/options"
    ? success({ projects, assignees: [agent, otherAgent] })
    : base(path, init));
}

function mockSchedules(auditSchedule = audit) {
  let schedules = [report, auditSchedule];
  const options: ScheduleOptions = { projects: [project, otherProject], assignees: [agent, otherAgent] };
  return vi.mocked(authFetch).mockImplementation(async (path, init) => {
    if (path === "/api/schedules") return success(schedules);
    if (path === "/api/schedules?projectUuid=reports") return success(schedules.filter((item) => item.projectUuid === project.uuid));
    if (path === "/api/schedules/options") return success(options);
    if (path === "/api/schedules/options?projectUuid=reports") return success({ ...options, assignees: [agent] });
    if (path === "/api/schedules/preview") return success(upcoming);
    if (path === "/api/schedules/daily-report/runs") return success([
      { uuid: "failed-run", scheduledFor: upcoming[0], startedAt: upcoming[0], trigger: "cron", outcome: "failed",
        taskUuid: null, missedCount: null, error: "Could not create scheduled task" },
    ]);
    if (path === "/api/schedules/daily-report" && init?.method === "PATCH") {
      const updated = { ...report, ...JSON.parse(String(init.body)) };
      schedules = schedules.map((item) => item.uuid === report.uuid ? updated : item);
      return success(updated);
    }
    if (path === "/api/schedules/daily-report" && init?.method === "DELETE") {
      schedules = schedules.filter((item) => item.uuid !== report.uuid);
      return success(null);
    }
    throw new Error(`Unexpected request ${path}`);
  });
}

/** `useIsMobile` reads `(max-width: 767px)`; jsdom has no matchMedia. */
function mockViewport({ mobile }: { mobile: boolean }) {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: mobile,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })));
}

async function selectOption(combobox: HTMLElement, option: string) {
  fireEvent.keyDown(combobox, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

function openTab(form: ReturnType<typeof within>, tab: "overview" | "calendar" | "cron") {
  fireEvent.mouseDown(form.getByRole("tab", { name: new RegExp(`^${en.schedules.editor.tabs[tab]}`) }), { button: 0 });
}

async function startDelete() {
  const row = await screen.findByRole("row", { name: /Daily report/ });
  const actions = within(row).getByRole("button", { name: en.schedules.rowActions.replace("{name}", report.name) });
  fireEvent.keyDown(actions, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitem", { name: en.schedules.delete }));
  return screen.findByRole("alertdialog", { name: en.schedules.deleteTitle });
}

beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  mockViewport({ mobile: false });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("Schedules dashboard", () => {
  it("shows schedule details and reloads the table with the selected project filter", async () => {
    const request = mockSchedules();
    renderLocalized();

    const row = await screen.findByRole("row", { name: /Daily report/ });
    const cells = within(row);
    expect(cells.getByText(project.name)).toBeVisible();
    expect(cells.getByText(agent.name)).toBeVisible();
    expect(cells.getByText(report.cron)).toBeVisible();
    expect(cells.getByText(/At 06:00 AM and 03:00 PM/)).toBeVisible();
    expect(cells.getByText(en.schedules.outcomes.created)).toBeVisible();
    expect(cells.getByRole("link", { name: en.schedules.viewTask })).toHaveAttribute(
      "href", "/projects/reports/tasks/report-task",
    );
    const auditRow = screen.getByRole("row", { name: /Daily audit/ });
    expect(within(auditRow).getByText(en.schedules.customSchedule)).toBeVisible();
    expect(within(auditRow).getByText(audit.cron)).toBeVisible();

    await selectOption(screen.getByRole("combobox", { name: en.schedules.filterProject }), project.name);
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith("/api/schedules?projectUuid=reports", expect.any(Object));
      expect(screen.getByRole("row", { name: /Daily report/ })).toBeVisible();
      expect(screen.queryByRole("row", { name: /Daily audit/ })).not.toBeInTheDocument();
    });
  });

  it.each(["0 8 * * 5-6L", "0 8 * * MON-FRI#2"])("shows the raw expression for ambiguous selector %s", async (cron) => {
    mockSchedules({ ...audit, cron });
    renderLocalized();
    const row = await screen.findByRole("row", { name: /Daily audit/ });
    expect(within(row).getByText(en.schedules.customSchedule)).toBeVisible();
    expect(within(row).getByText(cron)).toBeVisible();
  });

  it.each([
    ["0 8 L * *", /last day of the month/],
    ["0 8 * * 1#2", /second Monday of the month/],
    ["0 8 * * 5L", /last Friday of the month/],
    ["0 8 * * 05L", /last Friday of the month/],
    ["0 8 * * 01#2", /second Monday of the month/],
  ])("keeps the readable summary for %s", async (cron, summary) => {
    mockSchedules({ ...audit, cron });
    renderLocalized();
    const row = await screen.findByRole("row", { name: /Daily audit/ });
    expect(within(row).getByText(summary)).toBeVisible();
  });

  it("returns keyboard focus to the button that opened the create and history dialogs", async () => {
    mockSchedules();
    renderLocalized();
    await screen.findByRole("row", { name: /Daily report/ });
    const create = screen.getByRole("button", { name: en.schedules.create });
    fireEvent.click(create);
    const editor = await screen.findByRole("dialog", { name: en.schedules.editor.createTitle });
    fireEvent.click(within(editor).getByRole("button", { name: en.common.cancel }));
    await waitFor(() => expect(create).toHaveFocus());

    const reportButton = screen.getByRole("button", { name: report.name });
    fireEvent.click(reportButton);
    const history = await screen.findByRole("dialog", { name: en.schedules.history.title });
    fireEvent.click(within(history).getByRole("button", { name: en.schedules.close }));
    await waitFor(() => expect(reportButton).toHaveFocus());
  });

  it("localizes known failure messages in run history", async () => {
    mockSchedules();
    render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="UTC">
      <SchedulesDashboard checkingAccess={false} />
    </NextIntlClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: report.name }));
    expect(await screen.findByText(zh.schedules.history.failure.create)).toBeVisible();
    expect(screen.queryByText("Could not create scheduled task")).not.toBeInTheDocument();
  });

  it("previews the next five fire times in the entered time zone and filters the assignee picker", async () => {
    const request = mockSchedules();
    renderLocalized();

    await screen.findByRole("row", { name: /Daily report/ });
    fireEvent.click(screen.getByRole("button", { name: en.schedules.create }));
    const dialog = screen.getByRole("dialog", { name: en.schedules.editor.createTitle });
    const form = within(dialog);
    openTab(form, "cron");
    fireEvent.change(form.getByLabelText(en.schedules.editor.timezone), { target: { value: report.timezone } });
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: report.cron } });

    openTab(form, "calendar");
    const preview = await form.findByRole("list", { name: en.schedules.editor.nextRuns });
    expect(within(preview).getAllByRole("listitem")).toHaveLength(5);
    expect([...preview.querySelectorAll("time")].map((time) => time.dateTime)).toEqual(upcoming);
    expect(within(preview).getAllByText(/6:00 AM/)).toHaveLength(3);
    expect(request).toHaveBeenCalledWith("/api/schedules/preview", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ cron: report.cron, timezone: report.timezone }),
    }));

    openTab(form, "overview");
    await selectOption(form.getByRole("combobox", { name: en.schedules.editor.project }), project.name);
    const assignee = form.getByRole("combobox", { name: en.schedules.editor.assignee });
    await waitFor(() => expect(assignee).toBeEnabled());
    fireEvent.keyDown(assignee, { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: agent.name })).toBeVisible();
    expect(screen.queryByRole("option", { name: otherAgent.name })).not.toBeInTheDocument();
  });

  it("embeds a calendar of upcoming runs that follows the entered schedule and time zone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T12:00:00.000Z"));
    onTestFinished(() => { vi.useRealTimers(); });
    mockSchedules();
    renderLocalized();
    await screen.findByRole("row", { name: /Daily report/ });
    fireEvent.click(screen.getByRole("button", { name: en.schedules.create }));
    const form = within(screen.getByRole("dialog", { name: en.schedules.editor.createTitle }));
    openTab(form, "cron");
    fireEvent.change(form.getByLabelText(en.schedules.editor.timezone), { target: { value: "Asia/Tokyo" } });
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "0 9 * * *" } });

    openTab(form, "calendar");
    const calendar = await form.findByRole("region", { name: en.schedules.calendar.label });
    const times = () => [...calendar.querySelectorAll("time")];
    expect(times()).toHaveLength(23);
    expect(times().every((time) => time.dateTime.endsWith("T00:00:00.000Z"))).toBe(true);
    expect(within(calendar).getAllByText("9:00 AM").length).toBe(times().length);

    fireEvent.click(within(calendar).getByRole("button", { name: en.schedules.calendar.nextMonth }));
    expect(within(calendar).getByText("January 2027")).toBeVisible();
    fireEvent.change(form.getByLabelText(en.schedules.editor.timezone), { target: { value: "America/Phoenix" } });
    await waitFor(() => expect(times().length > 0 && times().every((time) => time.dateTime.endsWith("T16:00:00.000Z"))).toBe(true));
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "30 9 * * *" } });
    await waitFor(() => expect(times().length > 0 && times().every((time) => time.dateTime.endsWith("T16:30:00.000Z"))).toBe(true));
    // Paging survives edits and preview refetches.
    expect(form.getByRole("region", { name: en.schedules.calendar.label })).toHaveTextContent("January 2027");
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "0 9 * *" } });
    await waitFor(() => expect(form.queryByRole("region", { name: en.schedules.calendar.label })).not.toBeInTheDocument());
  });

  it("hides the calendar when the schedule never runs, but not on a transient preview failure", async () => {
    const request = mockSchedules();
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (path, init) => {
      if (path !== "/api/schedules/preview") return base(path, init);
      const { cron } = JSON.parse(String(init?.body));
      return cron === "0 0 31 2 *"
        ? Response.json({ success: false, error: { code: "BAD_REQUEST", message: "x", details: { reason: "noFutureRuns" } } }, { status: 400 })
        : Response.json({ success: false, error: { code: "INTERNAL_ERROR", message: "down" } }, { status: 500 });
    });
    renderLocalized();
    await screen.findByRole("row", { name: /Daily report/ });
    fireEvent.click(screen.getByRole("button", { name: en.schedules.create }));
    const form = within(screen.getByRole("dialog", { name: en.schedules.editor.createTitle }));
    openTab(form, "cron");
    fireEvent.change(form.getByLabelText(en.schedules.editor.timezone), { target: { value: "UTC" } });
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "0 0 31 2 *" } });

    // The form rejects it before asking the server, with the same rule save uses.
    expect(await form.findByRole("alert")).toHaveTextContent(/never runs/);
    openTab(form, "calendar");
    expect(form.queryByRole("region", { name: en.schedules.calendar.label })).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalledWith("/api/schedules/preview", expect.anything());

    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "0 9 * * *" } });
    expect(await form.findByText(en.schedules.editor.previewError)).toBeVisible();
    expect(form.getByRole("region", { name: en.schedules.calendar.label })).toBeVisible();
  });

  it("closes an unedited Day schedule without patching its cron", async () => {
    const request = mockSchedules();
    renderLocalized();
    const actions = await screen.findByRole("button", { name: en.schedules.rowActions.replace("{name}", report.name) });
    fireEvent.keyDown(actions, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: en.schedules.edit }));
    const dialog = await screen.findByRole("dialog", { name: en.schedules.editor.editTitle });
    openTab(within(dialog), "cron");
    expect(within(dialog).getByRole("radio", { name: en.schedules.builder.presets.day })).toBeChecked();
    const save = within(dialog).getByRole("button", { name: en.common.save });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(request).not.toHaveBeenCalledWith("/api/schedules/daily-report", expect.objectContaining({ method: "PATCH" }));
  });

  it("sends only changed fields so a rename cannot overwrite a concurrent pause", async () => {
    const request = mockSchedules();
    renderLocalized();
    const actions = await screen.findByRole("button", { name: en.schedules.rowActions.replace("{name}", report.name) });
    fireEvent.keyDown(actions, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: en.schedules.edit }));

    const dialog = await screen.findByRole("dialog", { name: en.schedules.editor.editTitle });
    fireEvent.change(within(dialog).getByLabelText(en.schedules.editor.name), { target: { value: "Renamed report" } });
    const save = within(dialog).getByRole("button", { name: en.common.save });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/schedules/daily-report", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ name: "Renamed report" }),
    })));
  });

  it("patches only the deployment flag and refreshes the displayed status", async () => {
    const request = mockSchedules();
    renderLocalized();
    const row = await screen.findByRole("row", { name: /Daily report/ });
    const status = () => within(row).queryByText(en.common.deployment);
    expect(status()).toBeVisible();
    const actions = within(row).getByRole("button", { name: en.schedules.rowActions.replace("{name}", report.name) });
    fireEvent.keyDown(actions, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: en.schedules.edit }));

    const dialog = within(await screen.findByRole("dialog", { name: en.schedules.editor.editTitle }));
    const deployment = dialog.getByRole("switch", { name: en.common.deployment });
    expect(deployment).toBeChecked();
    fireEvent.click(deployment);
    const save = dialog.getByRole("button", { name: en.common.save });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/schedules/daily-report", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ isDeploy: false }),
    })));
    await waitFor(() => {
      const updatedRow = screen.getByRole("row", { name: /Daily report/ });
      expect(within(updatedRow).queryByText(en.common.deployment)).not.toBeInTheDocument();
    });
  });

  it("defers deletion until confirmation and refreshes the list afterward", async () => {
    const request = mockSchedules();
    renderLocalized();
    const deletionRequests = () => request.mock.calls.filter(([, init]) => init?.method === "DELETE");

    const first = await startDelete();
    expect(first).toHaveTextContent(report.name);
    expect(deletionRequests()).toHaveLength(0);
    fireEvent.click(within(first).getByRole("button", { name: en.schedules.cancel }));
    await waitFor(() => expect(first).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", {
      name: en.schedules.rowActions.replace("{name}", report.name),
    })).toHaveFocus());
    expect(screen.getByRole("row", { name: /Daily report/ })).toBeVisible();
    expect(deletionRequests()).toHaveLength(0);

    const second = await startDelete();
    fireEvent.click(within(second).getByRole("button", { name: en.schedules.delete }));
    await waitFor(() => {
      expect(deletionRequests()).toHaveLength(1);
      expect(deletionRequests()[0][0]).toBe("/api/schedules/daily-report");
      expect(screen.queryByRole("row", { name: /Daily report/ })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("row", { name: /Daily audit/ })).toBeVisible();
  });

  it("shows the denial when the server answers 403", async () => {
    vi.mocked(authFetch).mockImplementation(async (path) => path === "/api/session"
      ? success({ user: { uuid: "member" }, company: { uuid: "company" } })
      : new Response(null, { status: 403 }));
    renderLocalized(<AuthProvider><SchedulesPage /></AuthProvider>);

    expect(await screen.findByText(en.schedules.forbidden)).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("Schedules grid view", () => {
  const actionsLabel = (name: string) => en.schedules.rowActions.replace("{name}", name);
  const card = (name: string) => screen.findByRole("group", { name });

  async function openMenu(trigger: HTMLElement) {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    return screen.findByRole("menu");
  }

  function expectSingleActionTriggers() {
    for (const schedule of [report, audit]) {
      expect(screen.getAllByRole("button", { name: actionsLabel(schedule.name) })).toHaveLength(1);
      expect(screen.getAllByLabelText(actionsLabel(schedule.name))).toHaveLength(1);
    }
  }

  it("defaults to the list, switches to cards and back, and remembers the choice", async () => {
    mockSchedules();
    renderLocalized();
    await screen.findByRole("row", { name: /Daily report/ });
    const toggle = within(screen.getByRole("group", { name: en.common.viewMode }));
    expect(toggle.getByRole("button", { name: en.common.listView })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("schedule-card")).not.toBeInTheDocument();
    expect(localStorage.getItem(SCHEDULES_VIEW_MODE_KEY)).toBeNull();

    fireEvent.click(toggle.getByRole("button", { name: en.common.gridView }));
    expect(await card(report.name)).toBeVisible();
    expect(screen.getAllByTestId("schedule-card")).toHaveLength(2);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(toggle.getByRole("button", { name: en.common.gridView })).toHaveAttribute("aria-pressed", "true");
    expect(localStorage.getItem(SCHEDULES_VIEW_MODE_KEY)).toBe("grid");
    expectSingleActionTriggers();

    fireEvent.click(toggle.getByRole("button", { name: en.common.listView }));
    expect(await screen.findByRole("table")).toBeVisible();
    expect(screen.queryByTestId("schedule-card")).not.toBeInTheDocument();
    expect(localStorage.getItem(SCHEDULES_VIEW_MODE_KEY)).toBe("list");
    expectSingleActionTriggers();
  });

  it("restores a stored grid and shows every field of the table row on each card", async () => {
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");
    mockSchedules();
    const { container } = renderLocalized();

    const reportCard = within(await card(report.name));
    expect(reportCard.getByText(project.name)).toBeVisible();
    expect(reportCard.getByText(agent.name)).toBeVisible();
    expect(reportCard.getByText(en.schedules.enabled)).toBeVisible();
    expect(reportCard.getByText(en.common.deployment)).toBeVisible();
    expect(reportCard.getByText(/At 06:00 AM and 03:00 PM/)).toBeVisible();
    expect(reportCard.getByText(report.cron)).toBeVisible();
    expect(reportCard.getByText(new RegExp(report.timezone))).toBeVisible();
    expect(container.querySelector(`time[datetime="${report.nextRunAt}"]`)).toHaveTextContent("Dec 6, 2026, 6:00 AM");
    expect(reportCard.getByText(en.schedules.outcomes.created)).toBeVisible();
    expect(reportCard.getByRole("link", { name: en.schedules.viewTask })).toHaveAttribute(
      "href", "/projects/reports/tasks/report-task",
    );
    expect(reportCard.getByRole("button", { name: en.schedules.pause })).toBeEnabled();

    const auditCard = within(await card(audit.name));
    expect(auditCard.getByText(otherProject.name)).toBeVisible();
    expect(auditCard.getByText(otherAgent.name)).toBeVisible();
    expect(auditCard.getByText(en.schedules.paused)).toBeVisible();
    expect(auditCard.getByText(en.schedules.customSchedule)).toBeVisible();
    expect(auditCard.getAllByText(en.schedules.noValue)).toHaveLength(2);
    expect(auditCard.queryByRole("link")).not.toBeInTheDocument();
    expect(auditCard.getByRole("button", { name: en.schedules.resume })).toBeEnabled();

    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expectSingleActionTriggers();
  });

  it.each([
    ["an invalid stored value", () => localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "cards")],
    ["unavailable storage", () => {
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    }],
  ])("falls back to the list on %s", async (_, arrange) => {
    arrange();
    mockSchedules();
    renderLocalized();
    expect(await screen.findByRole("row", { name: /Daily report/ })).toBeVisible();
    expect(screen.getByRole("button", { name: en.common.listView })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("schedule-card")).not.toBeInTheDocument();
  });

  it("shows the stacked list, never the grid, below md even when grid is stored", async () => {
    mockViewport({ mobile: true });
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");
    mockSchedules();
    renderLocalized();
    expect(await screen.findByRole("list", { name: en.schedules.title })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: en.common.gridView })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.queryByTestId("schedule-card")).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expectSingleActionTriggers();
  });

  it("shows the same empty, loading and error states as the list", async () => {
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");
    const request = mockSchedules();
    const base = request.getMockImplementation()!;
    let respond: (() => void) | undefined;
    request.mockImplementation(async (path, init) => {
      if (path !== "/api/schedules") return base(path, init);
      await new Promise<void>((resolve) => { respond = resolve; });
      return success([]);
    });
    renderLocalized();
    expect(await screen.findByText(en.schedules.loading)).toBeVisible();
    await waitFor(() => expect(respond).toBeDefined());
    await act(async () => respond!());
    expect(await screen.findByText(en.schedules.empty)).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    cleanup();

    request.mockImplementation(async (path, init) => path === "/api/schedules"
      ? Response.json({ success: false, error: { code: "INTERNAL_ERROR", message: "down" } }, { status: 500 })
      : base(path, init));
    renderLocalized();
    expect(await screen.findByRole("alert")).toHaveTextContent(en.schedules.loadError);
    expect(screen.queryByTestId("schedule-card")).not.toBeInTheDocument();
  });

  it("shows only Run history on the card of a schedule the viewer may not change", async () => {
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");
    mockEditRights(project);
    renderLocalized();

    const auditCard = within(await card(audit.name));
    expect(auditCard.getAllByRole("button").map((button) => button.textContent?.trim())).toEqual([en.schedules.history.title]);
    const reportCard = within(await card(report.name));
    expect(reportCard.getByRole("button", { name: en.schedules.runNow })).toBeEnabled();
    expect(reportCard.getByRole("button", { name: en.schedules.pause })).toBeEnabled();
    expect(reportCard.getByRole("button", { name: actionsLabel(report.name) })).toBeEnabled();
    expect(reportCard.queryByRole("button", { name: en.schedules.history.title })).not.toBeInTheDocument();
  });

  it("opens the history from a card without a menu and returns the focus to its button", async () => {
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");
    mockEditRights();
    renderLocalized();
    const button = within(await card(report.name)).getByRole("button", { name: en.schedules.history.title });
    expect(button).toHaveAccessibleDescription(report.name);
    button.focus();
    fireEvent.click(button);
    const history = await screen.findByRole("dialog", { name: en.schedules.history.title });
    fireEvent.click(within(history).getByRole("button", { name: en.schedules.close }));
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("runs and pauses from a card through the dashboard and disables actions while pending", async () => {
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");
    const request = mockSchedules();
    const base = request.getMockImplementation()!;
    let finishRun: (() => void) | undefined;
    request.mockImplementation(async (path, init) => {
      if (path === "/api/schedules/daily-report/run" && init?.method === "POST") {
        await new Promise<void>((resolve) => { finishRun = resolve; });
        return success({ uuid: "manual-run", scheduledFor: upcoming[0], startedAt: upcoming[0], trigger: "manual",
          outcome: "created", taskUuid: "new-task", missedCount: null, error: null });
      }
      if (path === "/api/schedules/daily-report/pause" && init?.method === "POST") return success({ ...report, enabled: false });
      return base(path, init);
    });
    renderLocalized();

    const reportCard = within(await card(report.name));
    const runNow = reportCard.getByRole("button", { name: en.schedules.runNow });
    expect(runNow).toHaveAccessibleDescription(report.name);
    runNow.focus();
    fireEvent.click(runNow);
    await waitFor(() => expect(finishRun).toBeDefined());
    for (const name of [report.name, audit.name]) {
      const each = within(await card(name));
      for (const button of each.getAllByRole("button")) expect(button).toBeDisabled();
    }
    // Browsers blur a focused element when it becomes disabled (HTML focus fixup); jsdom does not.
    // (jsdom's blur() ignores disabled elements, so move focus away and drop it on the body.)
    act(() => {
      const elsewhere = document.createElement("div");
      elsewhere.tabIndex = -1;
      document.body.append(elsewhere);
      elsewhere.focus();
      elsewhere.remove();
    });
    expect(runNow).not.toHaveFocus();
    await act(async () => finishRun!());
    expect(await screen.findByText(en.schedules.runResult.replace("{outcome}", en.schedules.outcomes.created))).toBeVisible();
    await waitFor(() => expect(reportCard.getByRole("button", { name: en.schedules.pause })).toBeEnabled());
    // Disabling the focused button while pending drops focus; it comes back when the run settles.
    expect(runNow).toHaveFocus();

    fireEvent.click(reportCard.getByRole("button", { name: en.schedules.pause }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      "/api/schedules/daily-report/pause", expect.objectContaining({ method: "POST" }),
    ));
  });

  it("returns focus to the card menu trigger after history, edit and delete dialogs", async () => {
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");
    const request = mockSchedules();
    renderLocalized();
    const trigger = within(await card(report.name)).getByRole("button", { name: actionsLabel(report.name) });

    fireEvent.click(within(await openMenu(trigger)).getByRole("menuitem", { name: en.schedules.history.title }));
    const history = await screen.findByRole("dialog", { name: en.schedules.history.title });
    fireEvent.click(within(history).getByRole("button", { name: en.schedules.close }));
    await waitFor(() => expect(trigger).toHaveFocus());

    fireEvent.click(within(await openMenu(trigger)).getByRole("menuitem", { name: en.schedules.edit }));
    const editor = await screen.findByRole("dialog", { name: en.schedules.editor.editTitle });
    fireEvent.click(within(editor).getByRole("button", { name: en.common.cancel }));
    await waitFor(() => expect(trigger).toHaveFocus());

    fireEvent.click(within(await openMenu(trigger)).getByRole("menuitem", { name: en.schedules.delete }));
    const confirm = await screen.findByRole("alertdialog", { name: en.schedules.deleteTitle });
    fireEvent.click(within(confirm).getByRole("button", { name: en.schedules.cancel }));
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
  });

  it("server-renders the list and hydrates without a mismatch when grid is stored", async () => {
    const { renderToString } = await import("react-dom/server");
    const { hydrateRoot } = await import("react-dom/client");
    mockSchedules();
    const tree = (
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <SchedulesDashboard checkingAccess={false} />
      </NextIntlClientProvider>
    );
    // A real server has no storage, so render before the preference exists.
    const html = renderToString(tree);
    localStorage.setItem(SCHEDULES_VIEW_MODE_KEY, "grid");

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    expect(within(container).getByRole("button", { name: en.common.listView })).toHaveAttribute("aria-pressed", "true");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, tree, { onRecoverableError: recoverable });
    });
    expect(recoverable).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(within(container).getByRole("button", { name: en.common.gridView })).toHaveAttribute("aria-pressed", "true");
    expect(await within(container).findByRole("group", { name: report.name })).toBeVisible();
    act(() => root?.unmount());
    container.remove();
  });
});

describe("Schedules list at narrow widths", () => {
  const actionsLabel = (name: string) => en.schedules.rowActions.replace("{name}", name);
  const { columns } = en.schedules;
  const allHeaders = [
    columns.name, columns.project, columns.cron, columns.assignee, columns.status, columns.nextRun, columns.lastRun,
    en.schedules.actions,
  ];
  const foldedHeaders = [columns.name, columns.cron, columns.status, columns.nextRun, en.schedules.actions];
  let resize: (width: number) => void;

  /** jsdom has no layout, so the list's own width is reported by hand. */
  function mockListWidth(initial: number) {
    let width = initial;
    const notify = new Set<() => void>();
    vi.stubGlobal("ResizeObserver", class {
      private report: () => void;
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        this.report = () => callback([{ contentRect: { width } }]);
      }
      // Browsers also report once on observe.
      observe() { notify.add(this.report); this.report(); }
      unobserve() {}
      disconnect() { notify.delete(this.report); }
    });
    resize = (next) => act(() => { width = next; notify.forEach((report) => report()); });
  }

  const headers = () => screen.getAllByRole("columnheader").map((header) => header.textContent);

  /** The value of a labelled field; throws unless the label occurs exactly once. */
  function fieldValue(container: HTMLElement, label: string) {
    const term = within(container).getByText(label, { selector: "dt" });
    return term.nextElementSibling as HTMLElement;
  }

  function expectEachValueOnce(container: HTMLElement) {
    const item = within(container);
    for (const text of [
      project.name, agent.name, report.cron, /At 06:00 AM and 03:00 PM/, new RegExp(report.timezone),
      en.schedules.enabled, en.common.deployment, "Dec 6, 2026, 6:00 AM", en.schedules.outcomes.created,
    ]) expect(item.getAllByText(text)).toHaveLength(1);
    expect(item.getByRole("button", { name: report.name })).toBeVisible();
    expect(item.getByRole("button", { name: actionsLabel(report.name) })).toBeEnabled();
    expect(item.getByRole("link", { name: en.schedules.viewTask })).toHaveAttribute("href", "/projects/reports/tasks/report-task");
  }

  it("folds project, assignee and last outcome by the list's own width, and unfolds them again", async () => {
    mockListWidth(500);
    mockSchedules();
    renderLocalized();
    const row = await screen.findByRole("row", { name: /Daily report/ });
    expect(headers()).toEqual(foldedHeaders);
    const [nameCell, , , nextRunCell] = within(row).getAllByRole("cell");
    expect(fieldValue(nameCell, columns.project)).toHaveTextContent(project.name);
    expect(fieldValue(nameCell, columns.assignee)).toHaveTextContent(agent.name);
    expect(fieldValue(nextRunCell, columns.lastRun)).toHaveTextContent(en.schedules.outcomes.created);
    expect(within(fieldValue(nextRunCell, columns.lastRun)).getByRole("link", { name: en.schedules.viewTask })).toBeVisible();
    expectEachValueOnce(row);

    resize(1012);
    expect(headers()).toEqual(allHeaders);
    expect(within(row).queryByText(columns.project)).not.toBeInTheDocument();
    expectEachValueOnce(row);

    resize(847);
    expect(headers()).toEqual(foldedHeaders);
  });

  it.each([[848, allHeaders], [847, foldedHeaders]])("decides a first load at a %dpx list width by the fold point", async (width, expected) => {
    mockListWidth(width);
    mockSchedules();
    renderLocalized();
    await screen.findByRole("row", { name: /Daily report/ });
    expect(headers()).toEqual(expected);
  });

  it("does not flip back when folding toggles a ~17px page scrollbar", async () => {
    mockListWidth(885);
    mockSchedules();
    renderLocalized();
    await screen.findByRole("row", { name: /Daily report/ });
    expect(headers()).toEqual(allHeaders);
    resize(868); // eight-column rows add a scrollbar
    expect(headers()).toEqual(allHeaders);
    resize(840);
    expect(headers()).toEqual(foldedHeaders);
    resize(857); // folded rows drop it again
    expect(headers()).toEqual(foldedHeaders);
  });

  it.each(["name", "menu"])("returns focus to the same schedule when the layout changes under a dialog opened from its %s", async (from) => {
    mockListWidth(1012);
    let setMobile: ((event: { matches: boolean }) => void) | undefined;
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: false,
      addEventListener: (_: string, listener: typeof setMobile) => { setMobile = listener; },
      removeEventListener: vi.fn(),
    })));
    mockSchedules();
    renderLocalized();
    const trigger = await screen.findByRole("button", { name: actionsLabel(report.name) });
    if (from === "name") fireEvent.click(screen.getByRole("button", { name: report.name }));
    else {
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("menuitem", { name: en.schedules.history.title }));
    }
    const history = await screen.findByRole("dialog", { name: en.schedules.history.title });
    act(() => setMobile!({ matches: true }));
    expect(trigger).not.toBeInTheDocument();
    fireEvent.click(within(history).getByRole("button", { name: en.schedules.close }));
    await waitFor(() => expect(screen.getByRole("button", { name: actionsLabel(report.name) })).toHaveFocus());
  });

  it("spans every folded column with the empty message", async () => {
    mockListWidth(500);
    const request = mockSchedules();
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (path, init) => path === "/api/schedules" ? success([]) : base(path, init));
    renderLocalized();
    expect(await screen.findByRole("cell", { name: en.schedules.empty })).toHaveAttribute("colspan", String(foldedHeaders.length));
  });

  it("stacks every field of a schedule below md, each labelled and present once", async () => {
    mockViewport({ mobile: true });
    mockSchedules();
    renderLocalized();
    const list = await screen.findByRole("list", { name: en.schedules.title });
    const [reportItem, auditItem] = within(list).getAllByRole("listitem");
    expectEachValueOnce(reportItem);
    expect(within(reportItem).getAllByRole("term").map((term) => term.textContent)).toEqual([
      columns.cron, columns.nextRun, columns.lastRun, columns.project, columns.assignee,
    ]);
    expect(fieldValue(reportItem, columns.project)).toHaveTextContent(project.name);
    expect(fieldValue(reportItem, columns.assignee)).toHaveTextContent(agent.name);
    expect(fieldValue(auditItem, columns.nextRun)).toHaveTextContent(en.schedules.noValue);
    expect(fieldValue(auditItem, columns.lastRun)).toHaveTextContent(en.schedules.noValue);
    expect(within(auditItem).getByText(en.schedules.paused)).toBeVisible();
  });

  it("shows the empty and error states below md", async () => {
    mockViewport({ mobile: true });
    const request = mockSchedules();
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (path, init) => path === "/api/schedules" ? success([]) : base(path, init));
    renderLocalized();
    expect(await screen.findByText(en.schedules.empty)).toBeVisible();
    cleanup();

    request.mockImplementation(async (path, init) => path === "/api/schedules"
      ? Response.json({ success: false, error: { code: "INTERNAL_ERROR", message: "down" } }, { status: 500 })
      : base(path, init));
    renderLocalized();
    expect(await screen.findByRole("alert")).toHaveTextContent(en.schedules.loadError);
    expect(screen.queryByRole("list", { name: en.schedules.title })).not.toBeInTheDocument();
  });

  it.each([
    ["table", () => mockListWidth(1012)],
    ["folded table", () => mockListWidth(500)],
    ["stacked list", () => mockViewport({ mobile: true })],
  ])("shows a menu only for schedules the viewer may change, and returns the focus, in the %s", async (_, arrange) => {
    arrange();
    mockEditRights(project);
    renderLocalized();

    const trigger = await screen.findByRole("button", { name: actionsLabel(report.name) });
    expect(screen.queryByRole("button", { name: actionsLabel(audit.name) })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.schedules.create })).toBeEnabled();
    expect(screen.queryByText(en.schedules.viewOnly)).not.toBeInTheDocument();

    for (const name of [report.name, audit.name]) {
      const nameButton = screen.getByRole("button", { name });
      fireEvent.click(nameButton);
      const history = await screen.findByRole("dialog", { name: en.schedules.history.title });
      fireEvent.click(within(history).getByRole("button", { name: en.schedules.close }));
      await waitFor(() => expect(nameButton).toHaveFocus());
    }

    for (const [item, role, title, close] of [
      [en.schedules.edit, "dialog", en.schedules.editor.editTitle, en.common.cancel],
      [en.schedules.delete, "alertdialog", en.schedules.deleteTitle, en.schedules.cancel],
    ] as const) {
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("menuitem", { name: item }));
      const dialog = await screen.findByRole(role, { name: title });
      fireEvent.click(within(dialog).getByRole("button", { name: close }));
      await waitFor(() => expect(trigger).toHaveFocus());
    }
  });

  it.each([
    ["table", () => mockListWidth(1012), allHeaders.slice(0, -1)],
    ["folded table", () => mockListWidth(500), foldedHeaders.slice(0, -1)],
    ["stacked list", () => mockViewport({ mobile: true }), []],
  ])("replaces Create with View only and drops every menu for a viewer in the %s", async (_, arrange, expectedHeaders) => {
    arrange();
    mockEditRights();
    renderLocalized();

    expect(await screen.findByRole("button", { name: report.name })).toBeVisible();
    expect(screen.getByText(en.schedules.viewOnly)).toBeVisible();
    expect(screen.queryByRole("button", { name: en.schedules.create })).not.toBeInTheDocument();
    for (const { name } of [report, audit]) {
      expect(screen.queryByRole("button", { name: actionsLabel(name) })).not.toBeInTheDocument();
    }
    expect(screen.queryAllByRole("columnheader").map((header) => header.textContent)).toEqual(expectedHeaders);
  });

  it("returns the focus to the schedule's name when the layout changes under a viewer's open history", async () => {
    mockListWidth(1012);
    let setMobile: ((event: { matches: boolean }) => void) | undefined;
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: false,
      addEventListener: (_: string, listener: typeof setMobile) => { setMobile = listener; },
      removeEventListener: vi.fn(),
    })));
    mockEditRights();
    renderLocalized();
    const inTable = await screen.findByRole("button", { name: report.name });
    fireEvent.click(inTable);
    const history = await screen.findByRole("dialog", { name: en.schedules.history.title });
    act(() => setMobile!({ matches: true }));
    expect(inTable).not.toBeInTheDocument();
    fireEvent.click(within(history).getByRole("button", { name: en.schedules.close }));
    await waitFor(() => expect(screen.getByRole("button", { name: report.name })).toHaveFocus());
  });

  it("spans the empty message over a viewer's columns", async () => {
    mockListWidth(500);
    const request = mockEditRights();
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (path, init) => path === "/api/schedules" ? success([]) : base(path, init));
    renderLocalized();
    await waitFor(() => expect(screen.getByRole("cell", { name: en.schedules.empty }))
      .toHaveAttribute("colspan", String(foldedHeaders.length - 1)));
  });
});

describe("Create and View only while the options load", () => {
  it.each(["load", "fail"])("keeps a disabled Create button while the options %s", async (state) => {
    const request = mockSchedules();
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (path, init) => {
      if (path !== "/api/schedules/options") return base(path, init);
      return state === "load" ? new Promise<Response>(() => {}) : new Response(null, { status: 500 });
    });
    renderLocalized();
    if (state === "fail") expect(await screen.findByRole("alert")).toBeVisible();
    else expect(screen.getByText(en.schedules.loading)).toBeVisible();
    expect(screen.getByRole("button", { name: en.schedules.create })).toBeDisabled();
    expect(screen.queryByText(en.schedules.viewOnly)).not.toBeInTheDocument();
  });
});
