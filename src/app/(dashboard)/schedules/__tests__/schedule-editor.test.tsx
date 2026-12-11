// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authFetch } from "@/lib/auth-client";
import { nextRuns } from "@/lib/cron";
import { describeCron } from "@/lib/cron-describe";
import { parseCronModel, serializeCronModel } from "@/lib/cron-model";
import type { CreateScheduleInput } from "@/services/schedule.service";
import en from "../../../../../messages/en.json";
import zh from "../../../../../messages/zh.json";
import { withField } from "../schedule-builder";
import { ScheduleEditor } from "../schedule-editor";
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
  return within(builder(dialog).getByRole("group", { name: b.fields[field] })).getByRole("button", { name });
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
    expect(within(dialog.getByRole("group", { name: e.when })).getByRole("group", { name: b.label })).toBeVisible();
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

  it("covers steps, months and days of the month, and keeps the day fields exclusive", async () => {
    const { dialog } = renderEditor();
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.minute }), b.every.minute);
    fireEvent.change(builder(dialog).getByLabelText(b.stepLabel.minute), { target: { value: "15" } });
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.hour }), b.any.hour);
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.month }), b.values.month);
    fireEvent.click(chip(dialog, "month", "Jun"));
    // Restricting the day of month resets the weekday picker to "any".
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.dayOfMonth }), b.values.dayOfMonth);
    expect(builder(dialog).getByRole("combobox", { name: b.fields.dayOfWeek })).toHaveTextContent(b.any.dayOfWeek);

    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("*/15 * 1 1,6 *");
  }, SLOW_TEST);

  it("keeps the step input in 'every' mode while it is typed one key at a time", async () => {
    const { dialog } = renderEditor();
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.minute }), b.every.minute);
    const step = builder(dialog).getByLabelText(b.stepLabel.minute);
    fireEvent.change(step, { target: { value: "" } });
    // A cleared field stays empty, so the next key is not appended to a forced "1".
    expect(step).toHaveValue(null);
    for (const value of ["1", "15"]) fireEvent.change(step, { target: { value } });
    expect(builder(dialog).getByRole("combobox", { name: b.fields.minute })).toHaveTextContent(b.every.minute);
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("*/15 9 * * 1-5");
  }, SLOW_TEST);

  it.each([["115"], ["0"], [""]])("does not submit while the step input shows %j", async (typed) => {
    const { dialog, onSave } = renderEditor();
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.minute }), b.every.minute);
    await fillRequired(dialog);
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
    const step = builder(dialog).getByLabelText(b.stepLabel.minute);
    for (const value of ["1", "11", typed]) fireEvent.change(step, { target: { value } });
    expect(dialog.getByText("*/11 9 * * 1-5")).toBeVisible();
    await waitFor(() => expect(save(dialog)).toBeEnabled(), SETTLE);
    // Enter submits without a blur; the browser's constraint validation is what blocks it.
    (step.closest("form") as HTMLFormElement).requestSubmit();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(onSave).not.toHaveBeenCalled();
  }, SLOW_TEST);

  it("clamps an out-of-range step only when the step input loses focus", async () => {
    const { dialog } = renderEditor();
    await selectOption(builder(dialog).getByRole("combobox", { name: b.fields.minute }), b.every.minute);
    const step = builder(dialog).getByLabelText(b.stepLabel.minute);
    fireEvent.change(step, { target: { value: "115" } });
    expect(step).toHaveValue(115);
    fireEvent.blur(step);
    expect(step).toHaveValue(60);
  }, SLOW_TEST);

  it("keeps the pickers and shows an inline error when the builder picks a date that never occurs", async () => {
    const { dialog } = renderEditor();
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

  it("withField resets the other day field only when both would be restricted", () => {
    const parsed = parseCronModel("0 9 * * 1-5");
    if (!parsed.ok || !parsed.representable) throw new Error("expected a builder model");
    const { model } = parsed;
    expect(serializeCronModel(withField(model, "dayOfMonth", { kind: "values", values: [1] }))).toBe("0 9 1 * *");
    expect(serializeCronModel(withField(model, "month", { kind: "values", values: [1] }))).toBe("0 9 * 1 1-5");
    expect(serializeCronModel(withField(model, "dayOfWeek", { kind: "any" }))).toBe("0 9 * * *");
  });
});

describe("ScheduleEditor advanced cron", () => {
  it("shows the current cron and carries representable edits back into the builder", async () => {
    const { dialog } = renderEditor();
    fireEvent.click(advancedSwitch(dialog));
    const input = dialog.getByLabelText(e.cron);
    expect(input).toHaveValue("0 9 * * 1-5");

    fireEvent.change(input, { target: { value: "30 8 * * SAT" } });
    fireEvent.click(advancedSwitch(dialog));
    expect(chip(dialog, "minute", ":30")).toHaveAttribute("aria-pressed", "true");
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
    expect(dialog.queryByRole("group", { name: b.label })).not.toBeInTheDocument();
    expect(await previewTimes(dialog)).toHaveLength(5);
  }, SLOW_TEST);

  it("opens a stored non-representable schedule as cron text", () => {
    const { dialog } = renderEditor({ ...existing, cron: "0 9 1 * 1" });
    expect(advancedSwitch(dialog)).toBeChecked();
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 9 1 * 1");
    expect(dialog.queryByRole("group", { name: b.label })).not.toBeInTheDocument();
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

  it("shows and re-enters steps up to croner's field bounds", () => {
    const { dialog } = renderEditor({ ...existing, cron: "0 0 */31 */12 *" });
    expect(advancedSwitch(dialog)).not.toBeChecked();
    const dayStep = builder(dialog).getByLabelText(b.stepLabel.dayOfMonth);
    expect(dayStep).toHaveValue(31);
    expect(dayStep).toHaveAttribute("max", "31");
    fireEvent.change(dayStep, { target: { value: "31" } });
    fireEvent.change(builder(dialog).getByLabelText(b.stepLabel.month), { target: { value: "12" } });
    fireEvent.click(advancedSwitch(dialog));
    expect(dialog.getByLabelText(e.cron)).toHaveValue("0 0 */31 */12 *");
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
