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

function chip(dialog: Scope, field: keyof typeof b.fields, name: string) {
  return within(dialog.getByRole("group", { name: b.fields[field] })).getByRole("button", { name });
}

function advancedSwitch(dialog: Scope) {
  return dialog.getByRole("switch", { name: e.advanced });
}

async function previewTimes(dialog: Scope) {
  const list = await dialog.findByRole("list", { name: e.nextRuns });
  return [...list.querySelectorAll("time")].map((time) => time.dateTime);
}

async function fillRequired(dialog: Scope) {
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

describe("ScheduleEditor builder", () => {
  it("creates a schedule from the builder alone and stores the serialized builder value", async () => {
    const { dialog, onSave } = renderEditor();
    expect(advancedSwitch(dialog)).not.toBeChecked();
    expect(dialog.queryByLabelText(e.cron)).not.toBeInTheDocument();
    expect(within(dialog.getByRole("group", { name: e.when })).getByRole("group", { name: b.presetLabel })).toBeVisible();
    expect(chip(dialog, "hour", "9 AM")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(chip(dialog, "hour", "2 PM"));
    fireEvent.click(chip(dialog, "hour", "9 AM"));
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
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0]).toMatchObject({ cron: expected, isDeploy: true });
  }, SLOW_TEST);

  it("keeps the pickers and shows an inline error when the builder picks a date that never occurs", async () => {
    const { dialog } = renderEditor();
    fireEvent.click(dialog.getByRole("radio", { name: b.presets.custom }));
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.dayOfMonth }), b.values.dayOfMonth);
    fireEvent.click(chip(dialog, "dayOfMonth", "30"));
    fireEvent.click(chip(dialog, "dayOfMonth", "1"));
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.month }), b.values.month);
    fireEvent.click(chip(dialog, "month", "Feb"));
    fireEvent.click(chip(dialog, "month", "Jan"));
    await fillRequired(dialog);

    expect(dialog.getByRole("alert")).toHaveTextContent(/never runs/);
    expect(chip(dialog, "month", "Feb")).toHaveAttribute("aria-pressed", "true");
    expect(save(dialog)).toBeDisabled();

    fireEvent.click(chip(dialog, "month", "Mar"));
    expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
  }, SLOW_TEST);
});

describe("ScheduleEditor advanced cron", () => {
  it("shows the current cron and carries representable edits back into the builder", async () => {
    const { dialog } = renderEditor();
    fireEvent.click(advancedSwitch(dialog));
    const input = dialog.getByLabelText(e.cron);
    expect(input).toHaveValue("0 9 * * 1-5");

    fireEvent.change(input, { target: { value: "30 8 * * SAT" } });
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByRole("radio", { name: ":30" })).toBeChecked();
    expect(chip(dialog, "hour", "8 AM")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "dayOfWeek", "Sat")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "dayOfWeek", "Mon")).toHaveAttribute("aria-pressed", "false");
  }, SLOW_TEST);

  it("keeps a non-representable cron in the cron input with its summary and no picker state", async () => {
    const { dialog } = renderEditor();
    fireEvent.click(advancedSwitch(dialog));
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: "0 9 1 * 1" } });

    expect(advancedSwitch(dialog)).toBeChecked();
    expect(advancedSwitch(dialog)).toBeDisabled();
    expect(dialog.getByText(e.notRepresentable)).toBeVisible();
    expect(dialog.getByText(describeCron("0 9 1 * 1")!)).toBeVisible();
    expect(dialog.queryByRole("group", { name: b.presetLabel })).not.toBeInTheDocument();
    expect(await previewTimes(dialog)).toHaveLength(5);
  }, SLOW_TEST);

  it("opens a stored non-representable schedule as cron text", () => {
    const { dialog } = renderEditor({ ...existing, cron: "0 9 1 * 1" });
    expect(advancedSwitch(dialog)).toBeChecked();
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 1 * 1");
    expect(dialog.queryByRole("group", { name: b.presetLabel })).not.toBeInTheDocument();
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

    fireEvent.click(advancedSwitch(dialog));
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: "0 9 * * MON-FRI" } });
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith("/api/schedules/preview", expect.objectContaining({
      body: expect.stringContaining("MON-FRI"),
    })));
    expect(dialog.getByText(summary)).toBeVisible();
    expect(await previewTimes(dialog)).toEqual(fromBuilder);
  }, SLOW_TEST);

  it("updates the summary live as the builder changes", () => {
    const { dialog } = renderEditor();
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    expect(dialog.getByText(describeCron("0 9 * * 1-6")!)).toBeVisible();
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

    fireEvent.click(advancedSwitch(dialog));
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: cron } });
    expect(dialog.getByRole("alert")).toHaveTextContent(message);
    expect(dialog.getByLabelText(e.cron)).toHaveAttribute("aria-invalid", "true");
    expect(save(dialog)).toBeDisabled();
    expect(advancedSwitch(dialog)).toBeDisabled();
    expect(dialog.getByText(e.builderNeedsValidCron)).toBeVisible();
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
    fireEvent.change(dialog.getByLabelText(e.timezone), { target: { value: "Mars/Olympus" } });
    expect(dialog.getByRole("alert")).toHaveTextContent(e.validation.timezone);
    expect(save(dialog)).toBeDisabled();
    fireEvent.submit(dialog.getByLabelText(e.timezone).closest("form")!);
    expect(onSave).not.toHaveBeenCalled();
  }, SLOW_TEST);

  it("shows the localized message instead of the English detail outside English", () => {
    const { dialog } = renderEditor(null, { locale: "zh", messages: zh });
    expect(dialog.getByRole("switch", { name: zh.common.deployment })).toBeVisible();
    fireEvent.click(dialog.getByRole("switch", { name: zh.schedules.editor.advanced }));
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
  ["0 9 L * *", "advanced"],
  ["0 9 * * 5#2", "advanced"],
  ["0 9 15W * *", "advanced"],
  ["0 9 1 * 1", "advanced"],
] as const;

describe("initialBuilderView", () => {
  it.each(roundTrips)("routes %s to %s", (cron, expected) => {
    const view = initialBuilderView(cron);
    expect(view.mode === "preset" ? view.preset : view.mode).toBe(expected);
  });
});

describe("ScheduleEditor round trips", () => {
  it.each(roundTrips)("saves %s unchanged from %s", async (cron, expected) => {
    const { dialog, onSave } = renderEditor({ ...existing, cron });
    if (expected === "advanced") {
      expect(advancedSwitch(dialog)).toBeChecked();
      expect(dialog.getByLabelText(e.cron)).toHaveValue(cron);
    } else {
      expect(dialog.getByRole("radio", { name: b.presets[expected] })).toBeChecked();
    }
    await waitFor(() => expect(save(dialog, en.common.save)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog, en.common.save));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].cron).toBe(cron);
  }, SLOW_TEST);

  it.each([
    ["0 9 * * MON-FRI", "0 9 * * MON-FRI"],
    ["30 8 * * 1,3,5", "30 8 * * 1-5"],
  ])("saves Week → Day → Week from %s as %s", async (cron, expected) => {
    const { dialog, onSave } = renderEditor({ ...existing, cron });
    fireEvent.click(dialog.getByRole("radio", { name: b.presets.day }));
    fireEvent.click(dialog.getByRole("radio", { name: b.presets.week }));
    await waitFor(() => expect(save(dialog, en.common.save)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog, en.common.save));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].cron).toBe(expected);
  }, SLOW_TEST);

  it("restores the named spelling after an equivalent Advanced edit", async () => {
    const { dialog, onSave } = renderEditor(existing);
    fireEvent.click(advancedSwitch(dialog));
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: "0 9 * * 1-5" } });
    await waitFor(() => expect(save(dialog, en.common.save)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog, en.common.save));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].cron).toBe(existing.cron);
  }, SLOW_TEST);

  it("keeps newly typed named days through Week and Custom", () => {
    const { dialog } = renderEditor();
    const typed = "0 8 * * MON-FRI";
    fireEvent.click(advancedSwitch(dialog));
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: typed } });
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByRole("radio", { name: b.presets.week })).toBeChecked();
    fireEvent.click(dialog.getByRole("radio", { name: b.presets.custom }));
    expect(chip(dialog, "hour", "8 AM")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByLabelText(e.cron)).toHaveValue(typed);
  });

  it("keeps the model and named text through Custom and Advanced", () => {
    const { dialog } = renderEditor(existing);
    fireEvent.click(dialog.getByRole("radio", { name: b.presets.custom }));
    expect(chip(dialog, "hour", "9 AM")).toHaveAttribute("aria-pressed", "true");
    expect(chip(dialog, "dayOfWeek", "Fri")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByLabelText(e.cron)).toHaveValue(existing.cron);
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByRole("radio", { name: b.presets.week })).toBeChecked();
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByLabelText(e.cron)).toHaveValue(existing.cron);
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: "0 9 */2 * *" } });
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByRole("radio", { name: b.presets.custom })).toBeChecked();
    expect(builder(dialog).getByLabelText(b.stepLabel.dayOfMonth)).toHaveValue(2);
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 */2 * *");
  }, SLOW_TEST);

  it("creates a weekday schedule at 9 AM by default", async () => {
    const { dialog, onSave } = renderEditor();
    expect(dialog.getByRole("radio", { name: b.presets.week })).toBeChecked();
    expect(chip(dialog, "hour", "9 AM")).toHaveAttribute("aria-pressed", "true");
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri"]) {
      expect(chip(dialog, "dayOfWeek", day)).toHaveAttribute("aria-pressed", "true");
    }
    await fillRequired(dialog);
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].cron).toBe("0 9 * * 1-5");
  }, SLOW_TEST);

  it.each(["0 9 * * MON-FRI", "0 9 * * 1,2,3,4,5"])("saves %s typed in Advanced on a new schedule as typed", async (typed) => {
    const { dialog, onSave } = renderEditor();
    fireEvent.click(advancedSwitch(dialog));
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: typed } });
    await fillRequired(dialog);
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].cron).toBe(typed);
  }, SLOW_TEST);
});

describe("ScheduleEditor existing schedules", () => {
  it("opens a parseable cron in the builder with its summary and leaves it unchanged unless edited", async () => {
    const { dialog, onSave } = renderEditor(existing);
    expect(advancedSwitch(dialog)).not.toBeChecked();
    expect(dialog.getByText("Every weekday at 9:00 AM")).toBeVisible();
    for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri"]) {
      expect(chip(dialog, "dayOfWeek", day)).toHaveAttribute("aria-pressed", "true");
    }
    // Picking a day and unpicking it restores the stored text rather than the canonical 1-5.
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    fireEvent.change(dialog.getByLabelText(e.name), { target: { value: "Renamed" } });

    await waitFor(() => expect(save(dialog, en.common.save)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog, en.common.save));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].cron).toBe("0 9 * * MON-FRI");
  }, SLOW_TEST);

  it("saves the canonical builder text once the schedule is edited", async () => {
    const { dialog, onSave } = renderEditor(existing);
    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    await waitFor(() => expect(save(dialog, en.common.save)).toBeEnabled(), SETTLE);
    fireEvent.click(save(dialog, en.common.save));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce(), SETTLE);
    expect(onSave.mock.calls[0][0].cron).toBe("0 9 * * 1-6");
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

    fireEvent.click(chip(dialog, "dayOfWeek", "Sat"));
    held[0].release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(save(dialog)).toBeDisabled();
    expect(dialog.queryByRole("list", { name: e.nextRuns })).not.toBeInTheDocument();

    await waitFor(() => expect(held).toHaveLength(2), SETTLE);
    expect(held[1].body.cron).toBe("0 9 * * 1-6");
    held[1].release();
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
  }, SLOW_TEST);

  it("shows the calendar for a runnable cron and none for one that parses but never runs", async () => {
    const { dialog } = renderEditor();
    expect(calendar()).toBeInTheDocument();
    expect(await previewTimes(dialog)).toHaveLength(5);

    fireEvent.click(advancedSwitch(dialog));
    fireEvent.change(dialog.getByLabelText(e.cron), { target: { value: "0 0 31 2 *" } });
    expect(dialog.getByRole("alert")).toHaveTextContent(/never runs/);
    expect(calendar()).not.toBeInTheDocument();
    expect(dialog.getByText(e.previewPrompt)).toBeVisible();
  }, SLOW_TEST);

  it("hides the calendar and explains when the server rejects the preview", async () => {
    vi.mocked(authFetch).mockImplementation(async (path) => {
      if (String(path).startsWith("/api/schedules/options")) return success({ projects: [project], assignees: [agent] });
      return Response.json(
        { success: false, error: { code: "VALIDATION_ERROR", message: "no runs", details: { reason: "noFutureRuns" } } },
        { status: 400 },
      );
    });
    const { dialog } = renderEditor();
    expect(calendar()).toBeInTheDocument();
    expect(await dialog.findByText(e.validation.noFutureRuns, undefined, SETTLE)).toBeVisible();
    expect(calendar()).not.toBeInTheDocument();
  }, SLOW_TEST);

  it("keeps the calendar and shows the generic message when the preview fails transiently", async () => {
    vi.mocked(authFetch).mockImplementation(async (path) => {
      if (String(path).startsWith("/api/schedules/options")) return success({ projects: [project], assignees: [agent] });
      throw new Error("offline");
    });
    const { dialog } = renderEditor();
    expect(await dialog.findByText(e.previewError, undefined, SETTLE)).toBeVisible();
    expect(calendar()).toBeInTheDocument();
  }, SLOW_TEST);
});
