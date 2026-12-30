// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authFetch } from "@/lib/auth-client";
import en from "../../../../../messages/en.json";
import SchedulesPage from "../page";
import { SchedulesDashboard } from "../schedules-dashboard";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
const { session } = vi.hoisted(() => ({ session: { loading: false, sessionEnded: false } }));
vi.mock("@/contexts/auth-context", () => ({ useAuth: () => session }));
vi.mock("@/lib/auth-client", () => ({ authFetch: vi.fn() }));

const s = en.schedules;
const at = s.at;
const project = { uuid: "reports", name: "Reports", canEdit: true };
const agent = { uuid: "ada", name: "Ada" };
const job = {
  uuid: "digest", name: "Weekly digest", projectUuid: project.uuid, assigneeUuid: agent.uuid,
  runAt: "2099-03-08T07:30:00.000Z", timezone: "America/New_York", state: "pending", enabled: true,
  template: { title: "Digest", acceptanceCriteriaItems: [{ description: "Sent", required: true }] },
};
const resolved = {
  instant: job.runAt, timezone: job.timezone, wallClock: "2099-03-08T03:30:00",
  requestedWallClock: "2099-03-08T02:30:00", adjustment: "gap-shifted",
};

function success(data: unknown) {
  return Response.json({ success: true, data });
}

async function openJobs(item = job, canEdit = true) {
  const request = vi.mocked(authFetch).mockImplementation(async (path, init) => {
    const url = new URL(String(path), "https://localhost");
    if (url.pathname === "/api/schedules") return success([]);
    if (url.pathname === "/api/schedules/options") return success({ projects: [{ ...project, canEdit }], assignees: [agent] });
    if (url.pathname === "/api/at-jobs/preview") {
      const body = JSON.parse(String(init?.body));
      if (body.when === "yesterday") {
        return Response.json({ success: false, error: { code: "BAD_REQUEST", details: { reason: "past" } } }, { status: 400 });
      }
      return success(resolved);
    }
    if (url.pathname === "/api/at-jobs" && !init?.method) {
      return success(url.searchParams.get("state") === "paused" ? [] : [item]);
    }
    if (init?.method === "DELETE") return success(null);
    return success({ atJob: item, resolved });
  });
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <SchedulesDashboard checkingAccess={false} />
    </NextIntlClientProvider>,
  );
  fireEvent.mouseDown(await screen.findByRole("tab", { name: at.tab }), { button: 0 });
  await screen.findByText(item.name);
  return request;
}

function change(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}

async function choose(field: HTMLElement, name: string) {
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name }));
}

beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("At jobs", () => {
  it.each(["", "?tab=at-jobs"])("asks for nothing once the session has ended: /schedules%s", async (query) => {
    window.history.replaceState(null, "", `/schedules${query}`);
    session.sessionEnded = true;
    try {
      render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><SchedulesPage /></NextIntlClientProvider>);
      expect(await screen.findByRole("status")).toHaveTextContent(s.loading);
      expect(authFetch).not.toHaveBeenCalled();
    } finally {
      session.sessionEnded = false;
      window.history.replaceState(null, "", "/");
    }
  });

  it("opens At jobs again after switching away from a missed notification", async () => {
    vi.mocked(authFetch).mockImplementation(async (path) =>
      success(String(path).includes("/options") ? { projects: [project], assignees: [agent] } : []));
    const page = () => <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <SchedulesPage />
    </NextIntlClientProvider>;
    window.history.replaceState(null, "", "/schedules?tab=at-jobs&keep=1");
    const view = render(page());
    try {
      expect(await screen.findByRole("heading", { name: at.tab })).toBeVisible();
      fireEvent.mouseDown(screen.getByRole("tab", { name: at.recurring }), { button: 0 });
      expect(window.location.search).toBe("?keep=1");
      view.rerender(page());
      expect(screen.getByRole("heading", { name: s.title })).toBeVisible();
      window.history.pushState(null, "", "/schedules?tab=at-jobs");
      view.rerender(page());
      expect(screen.getByRole("heading", { name: at.tab })).toBeVisible();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("combines the project and state filters", async () => {
    const request = await openJobs();
    await choose(screen.getByLabelText(s.filterProject), project.name);
    await choose(screen.getByLabelText(at.state), s.paused);
    await screen.findByText(at.empty);
    const urls = request.mock.calls.map(([path]) => new URL(String(path), "https://localhost"));
    expect(urls.some(({ pathname, searchParams }) => pathname === "/api/at-jobs" &&
      searchParams.get("projectUuid") === project.uuid && searchParams.get("state") === "paused")).toBe(true);
  });

  it.each([
    [s.pause, job, "/pause", "POST"],
    [s.resume, { ...job, enabled: false }, "/resume", "POST"],
    [s.runNow, job, "/run", "POST"],
    [s.delete, job, "", "DELETE"],
    [at.late, { ...job, state: "missed" }, "/run", "POST"],
    [at.dismiss, { ...job, state: "missed" }, "", "DELETE"],
  ] as const)("sends %s for the selected job", async (name, item, suffix, method) => {
    const request = await openJobs(item);
    if (item.state === "missed") expect(screen.getByText(at.missed, { selector: ":not(option)" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      `/api/at-jobs/digest${suffix}`, expect.objectContaining({ method }),
    ));
  });

  it("shows a viewer the jobs with View only and no action", async () => {
    await openJobs({ ...job, state: "missed" }, false);
    const panel = within(screen.getByRole("tabpanel", { name: at.tab }));
    expect(panel.getByText(s.viewOnly)).toBeVisible();
    expect(panel.queryAllByRole("button")).toEqual([]);
    cleanup();

    await openJobs();
    expect(screen.queryByText(s.viewOnly)).toBeNull();
    expect(screen.getByRole("button", { name: at.create })).toBeEnabled();
  });

  it("creates only after preview and pins the reviewed instant even for a phrase", async () => {
    const request = await openJobs();
    fireEvent.click(screen.getByRole("button", { name: at.create }));
    const form = within(await screen.findByRole("dialog"));
    const zone = form.getByLabelText(s.editor.timezone);
    expect(zone).toHaveValue(Intl.DateTimeFormat().resolvedOptions().timeZone);
    change(form.getByLabelText(s.editor.name), "Launch");
    change(form.getByLabelText(s.editor.title), "Publish");
    change(form.getByPlaceholderText(en.acceptanceCriteria.criterionPlaceholder), "Live");
    await choose(form.getByRole("combobox", { name: s.editor.project }), project.name);
    const assignee = form.getByRole("combobox", { name: s.editor.assignee });
    await waitFor(() => expect(assignee).toBeEnabled());
    await choose(assignee, agent.name);
    const save = form.getByRole("button", { name: en.common.create });
    const when = form.getByLabelText(at.when);
    change(zone, "No/Such_Zone");
    change(when, "yesterday");
    expect(form.getByText(s.editor.validation.timezone)).toBeVisible();
    expect(save).toBeDisabled();
    change(zone, job.timezone);
    expect(await form.findByText(at.past, {}, { timeout: 5000 })).toBeVisible();
    expect(save).toBeDisabled();
    change(when, "tomorrow at 2:30am");
    expect(save).toBeDisabled();
    expect(await form.findByText(at["gap-shifted"], {}, { timeout: 5000 })).toBeVisible();
    change(when, "");
    change(when, "tomorrow at 2:30am");
    expect(save).toBeDisabled();
    expect(form.queryByText(at["gap-shifted"])).toBeNull();
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 5000 });
    expect(form.getByText(/2099-03-08 03:30:00/)).toHaveAttribute("datetime", resolved.instant);
    expect(request).toHaveBeenCalledWith("/api/at-jobs/preview", expect.objectContaining({
      body: expect.stringContaining('"when":"tomorrow at 2:30am"'),
    }));
    fireEvent.click(save);
    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/at-jobs", expect.objectContaining({ method: "POST" })));
    const create = request.mock.calls.find(([path, init]) => path === "/api/at-jobs" && init?.method === "POST");
    const body = JSON.parse(String(create?.[1]?.body));
    expect(body).toMatchObject({ local: resolved.instant, timezone: job.timezone, projectUuid: project.uuid, name: "Launch" });
    expect(body).not.toHaveProperty("cron");
    expect(body).not.toHaveProperty("isDeploy");
  }, 20_000);

  it("renames without rescheduling or overwriting a concurrent pause", async () => {
    const request = await openJobs();
    fireEvent.click(screen.getByRole("button", { name: s.edit }));
    const form = within(await screen.findByRole("dialog"));
    change(form.getByLabelText(s.editor.name), "New digest");
    const save = form.getByRole("button", { name: en.common.save });
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 5000 });
    fireEvent.click(save);
    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/at-jobs/digest", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ name: "New digest" }),
    })));
  });

  it("invalidates the previous preview on edit and sends an absolute date-time", async () => {
    const request = await openJobs({ ...job, runAt: "2099-03-07T07:30:00.000Z" });
    fireEvent.click(screen.getByRole("button", { name: s.edit }));
    const form = within(await screen.findByRole("dialog"));
    const save = form.getByRole("button", { name: en.common.save });
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 5000 });
    change(form.getByLabelText(at.when), resolved.requestedWallClock);
    expect(save).toBeDisabled();
    await waitFor(() => expect(save).toBeEnabled(), { timeout: 5000 });
    expect(request).toHaveBeenCalledWith("/api/at-jobs/preview", expect.objectContaining({
      body: expect.stringContaining(`"local":"${resolved.requestedWallClock}"`),
    }));
    fireEvent.click(save);
    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/at-jobs/digest", expect.objectContaining({
      method: "PATCH", body: expect.stringContaining(`"local":"${resolved.instant}"`),
    })));
  }, 20_000);
});
