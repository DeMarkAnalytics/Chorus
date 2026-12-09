// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthProvider } from "@/contexts/auth-context";
import { authFetch } from "@/lib/auth-client";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import SchedulesPage from "../page";
import type { ScheduleDto, ScheduleOptions } from "../schedule-types";
import { SchedulesDashboard } from "../schedules-dashboard";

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
  nextRunAt: null,
  lastRunAt: null,
  lastRunOutcome: null,
  lastTaskUuid: null,
};

function success(data: unknown) {
  return Response.json({ success: true, data });
}

function renderLocalized(children = <SchedulesDashboard canViewSchedules checkingAccess={false} />) {
  return render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {children}
    </NextIntlClientProvider>,
  );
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
    if (path === "/api/schedules/daily-report" && init?.method === "PATCH") return success(report);
    if (path === "/api/schedules/daily-report" && init?.method === "DELETE") {
      schedules = schedules.filter((item) => item.uuid !== report.uuid);
      return success(null);
    }
    throw new Error(`Unexpected request ${path}`);
  });
}

async function selectOption(combobox: HTMLElement, option: string) {
  fireEvent.keyDown(combobox, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

/** New schedules open in the builder; switch to typed cron. */
function switchToCron(form: ReturnType<typeof within>) {
  fireEvent.click(form.getByRole("switch", { name: en.schedules.editor.advanced }));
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
});

afterEach(() => {
  cleanup();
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
      <SchedulesDashboard canViewSchedules checkingAccess={false} />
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
    switchToCron(form);
    fireEvent.change(form.getByLabelText(en.schedules.editor.timezone), { target: { value: report.timezone } });
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: report.cron } });

    const preview = await form.findByRole("list", { name: en.schedules.editor.nextRuns });
    expect(within(preview).getAllByRole("listitem")).toHaveLength(5);
    expect([...preview.querySelectorAll("time")].map((time) => time.dateTime)).toEqual(upcoming);
    expect(within(preview).getAllByText(/6:00 AM/)).toHaveLength(3);
    expect(request).toHaveBeenCalledWith("/api/schedules/preview", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ cron: report.cron, timezone: report.timezone }),
    }));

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
    switchToCron(form);
    fireEvent.change(form.getByLabelText(en.schedules.editor.timezone), { target: { value: "Asia/Tokyo" } });
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "0 9 * * *" } });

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
    switchToCron(form);
    fireEvent.change(form.getByLabelText(en.schedules.editor.timezone), { target: { value: "UTC" } });
    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "0 0 31 2 *" } });

    // The form rejects it before asking the server, with the same rule save uses.
    expect(await form.findByRole("alert")).toHaveTextContent(/never runs/);
    expect(form.queryByRole("region", { name: en.schedules.calendar.label })).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalledWith("/api/schedules/preview", expect.anything());

    fireEvent.change(form.getByLabelText(en.schedules.editor.cron), { target: { value: "0 9 * * *" } });
    expect(await form.findByText(en.schedules.editor.previewError)).toBeVisible();
    expect(form.getByRole("region", { name: en.schedules.calendar.label })).toBeVisible();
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

  it("blocks direct navigation when the session lacks agent dashboard access", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(success({ user: { uuid: "member" }, company: { uuid: "company" } }));
    renderLocalized(<AuthProvider><SchedulesPage /></AuthProvider>);

    expect(await screen.findByText(en.schedules.forbidden)).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(authFetch).toHaveBeenCalledExactlyOnceWith("/api/session", expect.any(Object));
  });
});
