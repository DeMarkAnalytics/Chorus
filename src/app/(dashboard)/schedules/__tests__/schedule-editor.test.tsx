// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authFetch } from "@/lib/auth-client";
import { nextRuns } from "@/lib/cron";
import { describeCron } from "@/lib/cron-describe";
import { serializeCronModel } from "@/lib/cron-model";
import type { CreateScheduleInput } from "@/services/schedule.service";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import { initialBuilderView, ScheduleEditor } from "../schedule-editor";
import type { ScheduleDto } from "../schedule-types";

vi.mock("@/lib/auth-client", () => ({
  authFetch: vi.fn(),
  purgeDeadSession: vi.fn(),
  resyncRefreshTokenFromStore: vi.fn(),
}));

const e = en.schedules.editor;
const b = en.schedules.builder;
const project = { uuid: "reports", name: "Reporting", canEdit: true };
const agent = { uuid: "ada", name: "Ada" };
const FROM = new Date("2026-12-08T12:00:00.000Z");
const existing: ScheduleDto = {
  uuid: "weekday-report",
  projectUuid: project.uuid,
  assigneeUuid: agent.uuid,
  name: "Weekday report",
  cron: "0 9 * * MON-FRI",
  timezone: "America/Phoenix",
  enabled: true,
  isDeploy: false,
  nextRunAt: null,
  lastRunAt: null,
  lastRunOutcome: null,
  lastTaskUuid: null,
  template: { title: "Report", description: null, acceptanceCriteriaItems: [{ description: "Published", required: true }] },
};

/** The preview is debounced and fetched, so allow for a loaded CI worker. */
const SETTLE = { timeout: 5_000 };
const SLOW_TEST = 20_000;

function success(data: unknown) {
  return Response.json({ success: true, data });
}

/** The preview route answers from the same croner path the runner uses. */
function mockServer() {
  return vi.mocked(authFetch).mockImplementation(async (path, init) => {
    if (String(path).startsWith("/api/schedules/options")) return success({ projects: [project], assignees: [agent] });
    if (path === "/api/schedules/preview") {
      const { cron, timezone } = JSON.parse(String(init?.body));
      return success(nextRuns(cron, timezone, FROM, 5).map((run) => run.toISOString()));
    }
    throw new Error(`Unexpected request ${path}`);
  });
}

function renderEditor(schedule: ScheduleDto | null = null, { locale = "en", messages = en } = {}) {
  const onSave = vi.fn<(input: CreateScheduleInput) => Promise<void>>().mockResolvedValue();
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <ScheduleEditor
        open
        onOpenChange={vi.fn()}
        onCloseAutoFocus={vi.fn()}
        schedule={schedule}
        projects={[project]}
        onSave={onSave}
      />
    </NextIntlClientProvider>,
  );
  const dialog = within(screen.getByRole("dialog"));
  return { onSave, dialog };
}

type Scope = ReturnType<typeof within>;

async function selectOption(combobox: HTMLElement, option: string) {
  fireEvent.keyDown(combobox, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

function builder(dialog: Scope) {
  return within(dialog.getByRole("group", { name: b.label }));
}

const TABS = ["overview", "calendar", "cron"] as const;
type Tab = (typeof TABS)[number];

function tab(dialog: Scope, name: Tab, text = e) {
  return dialog.getByRole("tab", { name: new RegExp(`^${text.tabs[name]}`) });
}

function openTab(dialog: Scope, name: Tab, text = e) {
  fireEvent.mouseDown(tab(dialog, name, text), { button: 0 });
}

function chip(dialog: Scope, field: keyof typeof b.fields, name: string) {
  return within(dialog.getByRole("group", { name: b.fields[field] })).getByRole("button", { name });
}

/** Types in the cron field, whichever tab is open. */
function typeCron(dialog: Scope, value: string) {
  fireEvent.change(dialog.getByLabelText(e.cron), { target: { value } });
}

function builderType(dialog: Scope, preset: keyof typeof b.presets) {
  return dialog.getByRole("radio", { name: b.presets[preset] });
}

/** The tabs a reader can tell are blocking Save: an icon plus screen-reader text. */
function markedTabs(dialog: Scope) {
  return TABS.filter((name) => {
    const marked = tab(dialog, name).textContent?.includes(e.tabs.needsAttention);
    expect(Boolean(tab(dialog, name).querySelector("svg"))).toBe(Boolean(marked));
    return marked;
  });
}

async function previewTimes(dialog: Scope) {
  openTab(dialog, "calendar");
  const list = await dialog.findByRole("list", { name: e.nextRuns }, SETTLE);
  return [...list.querySelectorAll("time")].map((time) => time.dateTime);
}

async function fillRequired(dialog: Scope) {
  openTab(dialog, "overview");
  fireEvent.change(dialog.getByLabelText(e.name), { target: { value: "Daily digest" } });
  fireEvent.change(dialog.getByLabelText(e.title), { target: { value: "Digest {{date}}" } });
  fireEvent.change(dialog.getByPlaceholderText(en.acceptanceCriteria.criterionPlaceholder), { target: { value: "Sent" } });
  await selectOption(dialog.getByRole("combobox", { name: e.project }), project.name);
  const assignee = dialog.getByRole("combobox", { name: e.assignee });
  await waitFor(() => expect(assignee).toBeEnabled(), SETTLE);
  await selectOption(assignee, agent.name);
}

function save(dialog: Scope, label = en.common.create) {
  return dialog.getByRole("button", { name: label });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FROM);
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  mockServer();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function clickSave(dialog: Scope, label = en.common.create) {
  await waitFor(() => expect(save(dialog, label)).toBeEnabled(), SETTLE);
  fireEvent.click(save(dialog, label));
}

async function saved(dialog: Scope, onSave: ReturnType<typeof renderEditor>["onSave"], label = en.common.create) {
  await clickSave(dialog, label);
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
  return onSave.mock.calls[0][0];
}

describe("ScheduleEditor tabs", () => {
  it.each([["create", null], ["edit", existing]] as const)("opens %s on Overview with each field on its own tab", async (_, schedule) => {
    const { dialog } = renderEditor(schedule);
    const calendar = () => dialog.queryByRole("region", { name: en.schedules.calendar.label });
    expect(dialog.getAllByRole("tab").map((item) => item.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(dialog.getAllByRole("tab").map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Overview/), "Calendar", "Cron schedule",
    ]);
    expect(dialog.queryByRole("switch", { name: "Edit as cron" })).not.toBeInTheDocument();

    const onOverview = [
      e.name, e.project, e.assignee, e.title, e.taskDescription, e.priority, e.storyPoints, e.enabled, en.common.deployment,
    ];
    const visible = (labels: string[], shown: boolean) => labels.forEach((label) => {
      if (shown) expect(dialog.getByLabelText(label)).toBeVisible();
      else expect(dialog.getByLabelText(label)).not.toBeVisible();
    });
    visible(onOverview, true);
    expect(dialog.getByText(e.criteria)).toBeVisible();
    expect(dialog.getByText(/{{datetime}}/)).toBeVisible();
    visible([e.cron, e.timezone], false);
    expect(dialog.getByText(e.nextRuns)).not.toBeVisible();
    expect(calendar()).not.toBeInTheDocument();

    openTab(dialog, "calendar");
    visible([...onOverview, e.cron, e.timezone], false);
    expect(await previewTimes(dialog)).toHaveLength(5);
    expect(calendar()).toBeVisible();

    openTab(dialog, "cron");
    visible(onOverview, false);
    visible([e.cron, e.timezone], true);
    expect(within(dialog.getByRole("group", { name: e.when })).getByRole("group", { name: b.presetLabel })).toBeVisible();
    expect(calendar()).not.toBeInTheDocument();
  }, SLOW_TEST);

  it("keeps typed text, builder choices, the builder type and the calendar month across tabs", async () => {
    const { dialog } = renderEditor(existing);
    fireEvent.change(dialog.getByLabelText(e.name), { target: { value: "Renamed" } });
    openTab(dialog, "cron");
    fireEvent.click(builderType(dialog, "custom"));
    fireEvent.click(chip(dialog, "hour", "14"));
    fireEvent.change(dialog.getByLabelText(e.timezone), { target: { value: "Asia/Tokyo" } });
    openTab(dialog, "calendar");
    fireEvent.click(await dialog.findByRole("button", { name: en.schedules.calendar.nextMonth }));
    expect(dialog.getByText("January 2027")).toBeVisible();

    openTab(dialog, "overview");
    expect(dialog.getByLabelText(e.name)).toHaveValue("Renamed");
    openTab(dialog, "cron");
    expect(builderType(dialog, "custom")).toBeChecked();
    expect(chip(dialog, "hour", "14")).toHaveAttribute("aria-pressed", "true");
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9,14 * * 1-5");
    expect(dialog.getByLabelText(e.timezone)).toHaveValue("Asia/Tokyo");
    openTab(dialog, "calendar");
    expect(dialog.getByText("January 2027")).toBeVisible();
  }, SLOW_TEST);

  it("puts focus in the name field when it opens", () => {
    const { dialog } = renderEditor(existing);
    expect(dialog.getByLabelText(e.name)).toHaveFocus();
  });

  it("starts a newly opened tab at the top", () => {
    const { dialog } = renderEditor();
    const scroller = dialog.getByLabelText(e.name).closest("form")!;
    scroller.scrollTop = 240;
    openTab(dialog, "cron");
    expect(scroller.scrollTop).toBe(0);
  });

  it("moves between tabs with the arrow keys", async () => {
    const { dialog } = renderEditor(existing);
    tab(dialog, "overview").focus();
    for (const [key, name] of [["ArrowRight", "calendar"], ["ArrowRight", "cron"], ["ArrowLeft", "calendar"]] as const) {
      fireEvent.keyDown(document.activeElement!, { key });
      await waitFor(() => expect(tab(dialog, name)).toHaveFocus());
      expect(tab(dialog, name)).toHaveAttribute("aria-selected", "true");
    }
  });

  it("keeps one-time jobs on a single page, with no message for an empty time zone", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <ScheduleEditor open onOpenChange={vi.fn()} onCloseAutoFocus={vi.fn()} schedule={null} projects={[project]}
          atJob={{ job: null, save: vi.fn() }} />
      </NextIntlClientProvider>,
    );
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("tab")).not.toBeInTheDocument();
    const zone = dialog.getByLabelText(e.timezone);
    fireEvent.change(zone, { target: { value: "" } });
    expect(zone).toHaveAttribute("aria-invalid", "false");
    expect(dialog.queryByText(e.validation.timezone)).not.toBeInTheDocument();
    fireEvent.change(zone, { target: { value: "Mars/Olympus" } });
    expect(dialog.getByText(e.validation.timezone)).toBeVisible();
  });

  it("opens the tab of a field the browser refuses and focuses it", async () => {
    const { dialog, onSave } = renderEditor(existing);
    const points = dialog.getByLabelText(e.storyPoints);
    fireEvent.change(points, { target: { value: "5000" } });
    openTab(dialog, "calendar");
    await clickSave(dialog, en.common.save);
    expect(tab(dialog, "overview")).toHaveAttribute("aria-selected", "true");
    expect(points).toBeVisible();
    expect(points).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
  }, SLOW_TEST);

  it("reveals only the first of several refused fields", async () => {
    const { dialog } = renderEditor({ ...existing, cron: "*/15 * * * *" });
    const points = dialog.getByLabelText(e.storyPoints);
    fireEvent.change(points, { target: { value: "-1" } });
    openTab(dialog, "cron");
    fireEvent.change(dialog.getByLabelText(b.stepLabel.minute), { target: { value: "1" } });
    await clickSave(dialog, en.common.save);
    expect(points).toHaveFocus();
  }, SLOW_TEST);

  it("shows a save error from every tab", async () => {
    const { dialog, onSave } = renderEditor(existing);
    onSave.mockRejectedValue(new Error("offline"));
    await clickSave(dialog, en.common.save);
    expect(await dialog.findByText(e.saveError)).toBeVisible();
    for (const name of TABS) {
      openTab(dialog, name);
      expect(dialog.getByText(e.saveError)).toBeVisible();
    }
  }, SLOW_TEST);
});

describe("ScheduleEditor tab marks", () => {
  it("marks Overview for each missing field of a new schedule, but not while agents load", async () => {
    let answer = () => {};
    const server = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (path, init) => {
      if (String(path).startsWith("/api/schedules/options")) await new Promise<void>((resolve) => { answer = resolve; });
      return server(path, init);
    });
    const { dialog } = renderEditor();
    expect(markedTabs(dialog)).toEqual(["overview"]);
    fireEvent.change(dialog.getByLabelText(e.name), { target: { value: "Daily digest" } });
    fireEvent.change(dialog.getByLabelText(e.title), { target: { value: "Digest" } });
    fireEvent.change(dialog.getByPlaceholderText(en.acceptanceCriteria.criterionPlaceholder), { target: { value: "Sent" } });
    expect(markedTabs(dialog)).toEqual(["overview"]);
    await selectOption(dialog.getByRole("combobox", { name: e.project }), project.name);
    expect(markedTabs(dialog)).toEqual([]);

    answer();
    await waitFor(() => expect(markedTabs(dialog)).toEqual(["overview"]), SETTLE);
    await selectOption(dialog.getByRole("combobox", { name: e.assignee }), agent.name);
    expect(markedTabs(dialog)).toEqual([]);
  }, SLOW_TEST);

  it.each([
    ["name", (dialog: Scope) => dialog.getByLabelText(e.name), " "],
    ["task title", (dialog: Scope) => dialog.getByLabelText(e.title), ""],
    ["acceptance criterion", (dialog: Scope) => dialog.getByPlaceholderText(en.acceptanceCriteria.criterionPlaceholder), ""],
    ["story points above 1000", (dialog: Scope) => dialog.getByLabelText(e.storyPoints), "1000.5"],
    ["story points below 0", (dialog: Scope) => dialog.getByLabelText(e.storyPoints), "-1"],
  ])("marks Overview for a bad %s and clears it once fixed", (_, field, value) => {
    const { dialog } = renderEditor(existing);
    expect(markedTabs(dialog)).toEqual([]);
    fireEvent.change(field(dialog), { target: { value } });
    expect(markedTabs(dialog)).toEqual(["overview"]);
    fireEvent.change(field(dialog), { target: { value: "8" } });
    expect(markedTabs(dialog)).toEqual([]);
  });

  it.each([
    ["an empty cron", e.cron, " ", "cron", "Enter a cron expression"],
    ["a wrong cron", e.cron, "61 * * * *", "cron", "Minute 61 is out of range (0-59)"],
    ["an empty time zone", e.timezone, "", "timezone", e.validation.timezone],
    ["a wrong time zone", e.timezone, "Mars/Olympus", "timezone", e.validation.timezone],
  ] as const)("marks Cron schedule for %s and says so on the summary line", (_, label, value, problem, reason) => {
    const { dialog } = renderEditor(existing);
    fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    expect(markedTabs(dialog)).toEqual(["cron"]);
    for (const name of TABS) {
      openTab(dialog, name);
      expect(dialog.getByText(e.summaryProblem[problem])).toBeVisible();
      expect(dialog.queryByText(/Every weekday at 9:00 AM/)).not.toBeInTheDocument();
    }
    expect(dialog.getByRole("alert")).toHaveTextContent(reason);
    expect(dialog.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
    expect(dialog.getByLabelText(label)).toHaveAccessibleDescription(expect.stringContaining(reason));
    expect(save(dialog, en.common.save)).toBeDisabled();
  });
});

describe("ScheduleEditor builder", () => {
  it("creates a schedule from the builder alone and stores the serialized builder value", async () => {
    const { dialog, onSave } = renderEditor();
    openTab(dialog, "cron");
    expect(chip(dialog, "hour", "09")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(chip(dialog, "hour", "14"));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9,14 * * 1-5");
    fireEvent.click(chip(dialog, "hour", "09"));
    fireEvent.click(chip(dialog, "dayOfWeek", "Fri"));
    await fillRequired(dialog);

    const deployment = dialog.getByRole("switch", { name: en.common.deployment });
    expect(deployment).not.toBeChecked();
    fireEvent.click(deployment);

    const expected = serializeCronModel({
      minute: { kind: "values", values: [0] },
      hour: { kind: "values", values: [14] },
      dayOfMonth: { kind: "any" },
      month: { kind: "any" },
      dayOfWeek: { kind: "values", values: [1, 2, 3, 4] },
    });
    expect(expected).toBe("0 14 * * 1-4");
    expect(await saved(dialog, onSave)).toMatchObject({ cron: expected, isDeploy: true });
  }, SLOW_TEST);

  it("keeps the pickers usable and shows an inline error when the builder picks a date that never occurs", async () => {
    const { dialog } = renderEditor();
    await fillRequired(dialog);
    openTab(dialog, "cron");
    fireEvent.click(builderType(dialog, "custom"));
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.dayOfMonth }), b.values.dayOfMonth);
    fireEvent.click(chip(dialog, "dayOfMonth", "30"));
    fireEvent.click(chip(dialog, "dayOfMonth", "1"));
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.month }), b.values.month);
    fireEvent.click(chip(dialog, "month", "Feb"));
    fireEvent.click(chip(dialog, "month", "Jan"));

    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 30 2 *");
    expect(dialog.getByRole("alert")).toHaveTextContent(/never runs/);
    expect(chip(dialog, "month", "Feb")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "month", "Feb")).toBeEnabled();
    expect(dialog.queryByText(e.builderPaused)).not.toBeInTheDocument();
    expect(save(dialog)).toBeDisabled();

    fireEvent.click(chip(dialog, "month", "Mar"));
    expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
  }, SLOW_TEST);

  it("keeps a step of 1, which the cron text cannot show", async () => {
    const { dialog } = renderEditor({ ...existing, cron: "0 9 */2 * *" });
    openTab(dialog, "cron");
    fireEvent.change(builder(dialog).getByLabelText(b.stepLabel.dayOfMonth), { target: { value: "1" } });
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 * * *");
    expect(builder(dialog).getByLabelText(b.stepLabel.dayOfMonth)).toHaveValue(1);
    expect(builderType(dialog, "custom")).toBeChecked();
  });
});

describe("ScheduleEditor typed cron", () => {
  it("shows a new meaning at once, in the simplest builder type that fits", () => {
    const { dialog } = renderEditor();
    openTab(dialog, "cron");
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 * * 1-5");
    typeCron(dialog, "30 8 * * SAT");
    expect(dialog.getByRole("radio", { name: ":30" })).toBeChecked();
    expect(chip(dialog, "hour", "08")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "dayOfWeek", "Sat")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "dayOfWeek", "Mon")).toHaveAttribute("aria-pressed", "false");
    typeCron(dialog, "0 9 1 JAN *");
    expect(builderType(dialog, "year")).toBeChecked();
    typeCron(dialog, "0 9 */2 * *");
    expect(builderType(dialog, "custom")).toBeChecked();
    expect(builder(dialog).getByLabelText(b.stepLabel.dayOfMonth)).toHaveValue(2);
    typeCron(dialog, "15 * * * *");
    expect(builderType(dialog, "hour")).toBeChecked();
  });

  it("leaves the builder type alone when the typed text means the same", () => {
    const { dialog } = renderEditor();
    openTab(dialog, "cron");
    fireEvent.click(builderType(dialog, "custom"));
    typeCron(dialog, "0 9 * * MON-FRI");
    expect(builderType(dialog, "custom")).toBeChecked();
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 * * MON-FRI");
    typeCron(dialog, "0 9 * * MON-SAT");
    expect(builderType(dialog, "week")).toBeChecked();
    typeCron(dialog, "0 9 * * *");
    expect(builderType(dialog, "day")).toBeChecked();
    typeCron(dialog, "0 9 * * 0-6");
    expect(builderType(dialog, "day")).toBeChecked();
  });

  it("replaces the pickers with a message for text the builder cannot show, and saves it", async () => {
    const { dialog, onSave } = renderEditor(existing);
    openTab(dialog, "cron");
    typeCron(dialog, "0 9 1 * 1");
    expect(dialog.getByText(e.notRepresentable)).toBeVisible();
    expect(dialog.getByLabelText(e.cron)).toHaveAccessibleDescription(e.notRepresentable);
    expect(dialog.getByText(describeCron("0 9 1 * 1")!)).toBeVisible();
    expect(dialog.queryByRole("group", { name: b.presetLabel })).not.toBeInTheDocument();
    expect(markedTabs(dialog)).toEqual([]);
    expect(await previewTimes(dialog)).toHaveLength(5);
    expect((await saved(dialog, onSave, en.common.save)).cron).toBe("0 9 1 * 1");
  }, SLOW_TEST);

  it.each(["", "0 9 * *", "61 9 * * *", "0 0 30 2 *"])("keeps the last choice but disables the pickers for %j", (text) => {
    const { dialog } = renderEditor();
    openTab(dialog, "cron");
    typeCron(dialog, "0 8 * * SAT");
    typeCron(dialog, text);
    expect(builderType(dialog, "week")).toBeChecked();
    expect(builderType(dialog, "week")).toBeDisabled();
    expect(chip(dialog, "hour", "08")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "hour", "08")).toBeDisabled();
    expect(chip(dialog, "dayOfWeek", "Sat")).toHaveAttribute("aria-pressed", "true");
    expect(dialog.getByText(e.builderPaused)).toBeVisible();
    expect(save(dialog)).toBeDisabled();

    typeCron(dialog, "0 7 * * SAT");
    expect(chip(dialog, "hour", "07")).toBeEnabled();
    expect(chip(dialog, "hour", "07")).toHaveAttribute("aria-pressed", "true");
    expect(dialog.queryByText(e.builderPaused)).not.toBeInTheDocument();
  });

  // Radix opens a Select on pointerdown, which browsers still send inside a disabled fieldset.
  it("does not open a Custom dropdown with the mouse while the text is half typed", () => {
    HTMLElement.prototype.hasPointerCapture ??= () => false;
    const { dialog } = renderEditor({ ...existing, cron: "0 9 */2 * *" });
    openTab(dialog, "cron");
    const mode = builder(dialog).getByRole("combobox", { name: b.fields.hour });
    const press = () => fireEvent.pointerDown(mode, { button: 0, ctrlKey: false, pointerType: "mouse" });
    typeCron(dialog, "0 9 */2 *");
    press();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    typeCron(dialog, "0 9 */2 * *");
    press();
    expect(screen.getAllByRole("option")).toHaveLength(3);
  });

  it("keeps the message while a stored 0 9 L * * is edited, until the builder can show the text", () => {
    const { dialog } = renderEditor({ ...existing, cron: "0 9 L * *" });
    openTab(dialog, "cron");
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 L * *");
    for (const text of ["0 9 L * *", "0 9 L *", "", "0 9 31 2 *"]) {
      typeCron(dialog, text);
      expect(dialog.getByText(e.notRepresentable)).toBeVisible();
      expect(dialog.queryByRole("group", { name: b.presetLabel })).not.toBeInTheDocument();
    }
    typeCron(dialog, "0 9 1 * *");
    expect(dialog.queryByText(e.notRepresentable)).not.toBeInTheDocument();
    expect(builderType(dialog, "month")).toBeChecked();
  });
});

describe("ScheduleEditor summary and preview", () => {
  it("shows the same summary and five next runs for builder and typed cron", async () => {
    const { dialog } = renderEditor();
    const summary = describeCron("0 9 * * 1-5")!;
    expect(summary).toBe("Every weekday at 9:00 AM");
    expect(dialog.getByText(summary)).toBeVisible();
    const fromBuilder = await previewTimes(dialog);
    expect(fromBuilder).toHaveLength(5);

    typeCron(dialog, "0 9 * * MON-FRI");
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith("/api/schedules/preview", expect.objectContaining({
      body: expect.stringContaining("MON-FRI"),
    })));
    expect(dialog.getByText(summary)).toBeVisible();
    expect(await previewTimes(dialog)).toEqual(fromBuilder);
  }, SLOW_TEST);

  it("updates the summary live as the builder changes and shows it with the time zone on every tab", () => {
    const { dialog } = renderEditor(existing);
    openTab(dialog, "cron");
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    for (const name of TABS) {
      openTab(dialog, name);
      const line = dialog.getByText(describeCron("0 9 * * 1-6")!);
      expect(line).toBeVisible();
      expect(line.closest("p")).toHaveTextContent("· America/Phoenix");
    }
  });

  it("uses cronstrue for the summary outside English", () => {
    const { dialog } = renderEditor(null, { locale: "zh", messages: zh });
    expect(dialog.getByText(/上午 09:00/)).toBeVisible();
  });
});

describe("ScheduleEditor time zone", () => {
  it("defaults to the browser time zone and saves the selected one", async () => {
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const { dialog, onSave } = renderEditor();
    expect(dialog.getByLabelText(e.timezone)).toHaveValue(browserZone);

    fireEvent.change(dialog.getByLabelText(e.timezone), { target: { value: "Asia/Tokyo" } });
    await fillRequired(dialog);
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith("/api/schedules/preview", expect.objectContaining({
      body: JSON.stringify({ cron: "0 9 * * 1-5", timezone: "Asia/Tokyo" }),
    })));
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].timezone).toBe("Asia/Tokyo");
  }, SLOW_TEST);
});

describe("ScheduleEditor validation", () => {
  it.each([
    ["61 * * * *", /Minute 61 is out of range/],
    ["0 9 * *", /Expected 5 fields/],
    ["0 0 31 2 *", /never runs/],
  ])("blocks save with an inline error for %s", async (cron, message) => {
    const { dialog, onSave } = renderEditor();
    await fillRequired(dialog);
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);

    openTab(dialog, "cron");
    typeCron(dialog, cron);
    expect(dialog.getByRole("alert")).toHaveTextContent(message);
    expect(dialog.getByLabelText(e.cron)).toHaveAttribute("aria-invalid", "true");
    expect(save(dialog)).toBeDisabled();
    fireEvent.submit(dialog.getByLabelText(e.cron).closest("form")!);
    expect(onSave).not.toHaveBeenCalled();
    const previewed = vi.mocked(authFetch).mock.calls
      .filter(([path]) => path === "/api/schedules/preview")
      .map(([, init]) => JSON.parse(String(init?.body)).cron);
    expect(previewed).not.toContain(cron);
  }, SLOW_TEST);

  it("blocks save with an inline error for an invalid time zone", async () => {
    const { dialog, onSave } = renderEditor();
    await fillRequired(dialog);
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
    openTab(dialog, "cron");
    fireEvent.change(dialog.getByLabelText(e.timezone), { target: { value: "Mars/Olympus" } });
    expect(dialog.getByRole("alert")).toHaveTextContent(e.validation.timezone);
    expect(save(dialog)).toBeDisabled();
    fireEvent.submit(dialog.getByLabelText(e.timezone).closest("form")!);
    expect(onSave).not.toHaveBeenCalled();
  }, SLOW_TEST);

  it("shows the localized message instead of the English detail outside English", () => {
    const { dialog } = renderEditor(null, { locale: "zh", messages: zh });
    expect(dialog.getByRole("switch", { name: zh.common.deployment })).toBeVisible();
    openTab(dialog, "cron", zh.schedules.editor);
    fireEvent.change(dialog.getByLabelText(zh.schedules.editor.cron), { target: { value: "61 * * * *" } });
    expect(dialog.getByRole("alert")).toHaveTextContent(zh.schedules.editor.validation.cron);
  });
});

const roundTrips = [
  ["15 * * * *", "hour"],
  ["0 9 * * *", "day"],
  ["0 9 * * 1-5", "week"],
  ["30 8 * * 1,3,5", "week"],
  ["0 9 1,15 * *", "month"],
  ["0 9 1 1 *", "year"],
  ["0 9 * * 0-6", "week"],
  ["*/15 * * * *", "hour"],
  ["0 */2 * * *", "day"],
  ["0 9 */2 * *", "custom"],
  ["0 9 * * MON-FRI", "week"],
  ["0 9 1 JAN *", "year"],
  ["0 9 L * *", "text"],
  ["0 9 * * 5#2", "text"],
  ["0 9 15W * *", "text"],
  ["0 9 1 * 1", "text"],
] as const;

describe("initialBuilderView", () => {
  it.each(roundTrips)("routes %s to %s", (cron, expected) => {
    const view = initialBuilderView(cron);
    expect(view.mode === "preset" ? view.preset : view.mode).toBe(expected);
  });
});

describe("ScheduleEditor saved cron", () => {
  it.each(roundTrips)("saves %s unchanged from %s", async (cron, expected) => {
    const { dialog, onSave } = renderEditor({ ...existing, cron });
    openTab(dialog, "cron");
    expect(dialog.getByLabelText(e.cron)).toHaveValue(cron);
    if (expected === "text") expect(dialog.getByText(e.notRepresentable)).toBeVisible();
    else expect(builderType(dialog, expected)).toBeChecked();
    expect((await saved(dialog, onSave, en.common.save)).cron).toBe(cron);
  }, SLOW_TEST);

  it.each([
    ["0 9 * * MON-FRI", "0 9 * * MON-FRI"],
    ["30 8 * * 1,3,5", "30 8 * * 1-5"],
  ])("saves Week → Day → Week from %s as %s", async (cron, expected) => {
    const { dialog, onSave } = renderEditor({ ...existing, cron });
    openTab(dialog, "cron");
    fireEvent.click(builderType(dialog, "day"));
    fireEvent.click(builderType(dialog, "week"));
    expect(dialog.getByLabelText(e.cron)).toHaveValue(expected);
    expect((await saved(dialog, onSave, en.common.save)).cron).toBe(expected);
  }, SLOW_TEST);

  it("saves the typed spelling of an existing schedule even when it means the same", async () => {
    const { dialog, onSave } = renderEditor({ ...existing, cron: "0 9 * * 1-5" });
    typeCron(dialog, "0 9 * * MON-FRI");
    expect((await saved(dialog, onSave, en.common.save)).cron).toBe("0 9 * * MON-FRI");
  }, SLOW_TEST);

  it("keeps typed named days until a builder choice changes the schedule", () => {
    const { dialog } = renderEditor();
    openTab(dialog, "cron");
    typeCron(dialog, "0 8 * * MON-FRI");
    expect(builderType(dialog, "week")).toBeChecked();
    fireEvent.click(builderType(dialog, "custom"));
    expect(chip(dialog, "hour", "08")).toHaveAttribute("aria-pressed", "true");
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 8 * * MON-FRI");
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 8 * * 1-6");
  });

  it("creates a weekday schedule at 9 AM by default", async () => {
    const { dialog, onSave } = renderEditor();
    openTab(dialog, "cron");
    expect(builderType(dialog, "week")).toBeChecked();
    expect(chip(dialog, "hour", "09")).toHaveAttribute("aria-pressed", "true");
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri"]) {
      expect(chip(dialog, "dayOfWeek", day)).toHaveAttribute("aria-pressed", "true");
    }
    await fillRequired(dialog);
    expect((await saved(dialog, onSave)).cron).toBe("0 9 * * 1-5");
  }, SLOW_TEST);

  it.each(["0 9 * * MON-FRI", "0 9 * * 1,2,3,4,5"])("saves %s typed on a new schedule as typed", async (typed) => {
    const { dialog, onSave } = renderEditor();
    typeCron(dialog, typed);
    await fillRequired(dialog);
    expect((await saved(dialog, onSave)).cron).toBe(typed);
  }, SLOW_TEST);

  it("puts the stored text back when builder choices return to the stored schedule", async () => {
    const { dialog, onSave } = renderEditor(existing);
    openTab(dialog, "cron");
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 * * 1-6");
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 * * MON-FRI");
    fireEvent.change(dialog.getByLabelText(e.name), { target: { value: "Renamed" } });
    expect((await saved(dialog, onSave, en.common.save)).cron).toBe("0 9 * * MON-FRI");
  }, SLOW_TEST);

  it("saves the canonical builder text once the schedule is edited", async () => {
    const { dialog, onSave } = renderEditor(existing);
    openTab(dialog, "cron");
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    expect((await saved(dialog, onSave, en.common.save)).cron).toBe("0 9 * * 1-6");
  }, SLOW_TEST);
});

describe("ScheduleEditor preview gate and calendar", () => {
  const calendar = () => screen.queryByRole("region", { name: en.schedules.calendar.label });

  /** Preview answers wait for the test, so it can assert on the in-between state. */
  function holdPreviews() {
    const held: { body: { cron: string; timezone: string }; release: () => void }[] = [];
    vi.mocked(authFetch).mockImplementation(async (path, init) => {
      if (String(path).startsWith("/api/schedules/options")) return success({ projects: [project], assignees: [agent] });
      const body = JSON.parse(String(init?.body));
      await new Promise<void>((release) => held.push({ body, release }));
      return success(nextRuns(body.cron, body.timezone, FROM, 5).map((run) => run.toISOString()));
    });
    return held;
  }

  it("keeps save disabled until the preview for the current cron and time zone arrives", async () => {
    const held = holdPreviews();
    const { dialog } = renderEditor();
    await fillRequired(dialog);
    await waitFor(() => expect(held).toHaveLength(1), SETTLE);
    expect(markedTabs(dialog)).toEqual([]);
    openTab(dialog, "calendar");
    expect(dialog.getByText(e.previewLoading)).toBeVisible();
    expect(save(dialog)).toBeDisabled();

    held[0].release();
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);

    fireEvent.change(dialog.getByLabelText(e.timezone), { target: { value: "Asia/Tokyo" } });
    expect(save(dialog)).toBeDisabled();
    await waitFor(() => expect(held).toHaveLength(2), SETTLE);
    expect(held[1].body.timezone).toBe("Asia/Tokyo");
    expect(save(dialog)).toBeDisabled();
    held[1].release();
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
  }, SLOW_TEST);

  it("ignores a late preview for a superseded cron", async () => {
    const held = holdPreviews();
    const { dialog } = renderEditor();
    await fillRequired(dialog);
    await waitFor(() => expect(held).toHaveLength(1), SETTLE);

    openTab(dialog, "cron");
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    held[0].release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(save(dialog)).toBeDisabled();
    openTab(dialog, "calendar");
    expect(dialog.queryByRole("list", { name: e.nextRuns })).not.toBeInTheDocument();

    await waitFor(() => expect(held).toHaveLength(2), SETTLE);
    expect(held[1].body.cron).toBe("0 9 * * 1-6");
    held[1].release();
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
  }, SLOW_TEST);

  it("shows the calendar for a runnable cron and none for one that parses but never runs", async () => {
    const { dialog } = renderEditor();
    expect(await previewTimes(dialog)).toHaveLength(5);
    expect(calendar()).toBeVisible();

    typeCron(dialog, "0 0 31 2 *");
    expect(calendar()).not.toBeInTheDocument();
    expect(dialog.getByText(e.previewPrompt)).toBeVisible();
    openTab(dialog, "cron");
    expect(dialog.getByRole("alert")).toHaveTextContent(/never runs/);
  }, SLOW_TEST);

  function rejectPreviews(reason: string) {
    vi.mocked(authFetch).mockImplementation(async (path) => {
      if (String(path).startsWith("/api/schedules/options")) return success({ projects: [project], assignees: [agent] });
      return Response.json(
        { success: false, error: { code: "VALIDATION_ERROR", message: "refused", details: { reason } } },
        { status: 400 },
      );
    });
  }

  it.each([
    ["noFutureRuns", e.cron, e.timezone],
    ["timezone", e.timezone, e.cron],
  ] as const)("shows a server refusal for %s next to its field and hides the calendar", async (reason, field, other) => {
    rejectPreviews(reason);
    const { dialog } = renderEditor(existing);
    openTab(dialog, "calendar");
    expect(calendar()).toBeInTheDocument();
    await waitFor(() => expect(markedTabs(dialog)).toEqual(["cron"]), SETTLE);
    expect(calendar()).not.toBeInTheDocument();
    expect(dialog.getByText(e.previewPrompt)).toBeVisible();
    expect(dialog.getByText(e.summaryProblem.refused)).toBeVisible();
    expect(save(dialog, en.common.save)).toBeDisabled();

    openTab(dialog, "cron");
    expect(dialog.getByRole("alert")).toHaveTextContent(e.validation[reason]);
    expect(dialog.getByLabelText(field)).toHaveAccessibleDescription(e.validation[reason]);
    expect(dialog.getByLabelText(field)).toHaveAttribute("aria-invalid", "true");
    expect(dialog.getByLabelText(other)).toHaveAttribute("aria-invalid", "false");
  }, SLOW_TEST);

  it("keeps the calendar and shows the generic message there when the preview fails transiently", async () => {
    vi.mocked(authFetch).mockImplementation(async (path) => {
      if (String(path).startsWith("/api/schedules/options")) return success({ projects: [project], assignees: [agent] });
      throw new Error("offline");
    });
    const { dialog } = renderEditor(existing);
    openTab(dialog, "calendar");
    expect(await dialog.findByText(e.previewError, undefined, SETTLE)).toBeVisible();
    expect(calendar()).toBeVisible();
    expect(markedTabs(dialog)).toEqual(["calendar"]);
    expect(dialog.getByText("Every weekday at 9:00 AM")).toBeVisible();
  }, SLOW_TEST);
});
