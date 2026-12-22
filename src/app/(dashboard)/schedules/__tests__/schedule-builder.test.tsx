// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCronModel, serializeCronModel, type CronFieldName, type CronModel } from "@/lib/cron-model";
import { detectPreset, switchPreset, type SchedulePreset } from "@/lib/cron-presets";
import en from "../../../../../messages/en.json";
import { DEFAULT_BUILDER_CRON, PresetScheduleBuilder, withField } from "../schedule-builder";

const b = en.schedules.builder;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderBuilder(preset: SchedulePreset, cron = DEFAULT_BUILDER_CRON, locale = "en") {
  const parsed = parseCronModel(cron);
  if (!parsed.ok || !parsed.representable) throw new Error("expected a builder model");
  const model = switchPreset(parsed.model, preset);
  const changed = vi.fn();
  function ControlledBuilder() {
    const [view, setView] = useState<{ preset: SchedulePreset; model: CronModel }>({ preset, model });
    return (
      <form>
        <PresetScheduleBuilder idPrefix="test" {...view} onChange={(next) => {
          changed(next);
          setView(next);
        }} />
        <output>{serializeCronModel(view.model)}</output>
      </form>
    );
  }
  render(
    <NextIntlClientProvider locale={locale} messages={en} timeZone="UTC">
      <ControlledBuilder />
    </NextIntlClientProvider>,
  );
  return { model, changed };
}

function grid(field: CronFieldName) {
  return screen.getByRole("group", { name: b.fields[field] });
}

function radio(name: string) {
  return screen.getByRole("radio", { name });
}

function enter(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

const fieldsByPreset = {
  hour: ["minute"],
  day: ["minute", "hour"],
  week: ["minute", "hour", "dayOfWeek"],
  month: ["minute", "hour", "dayOfMonth"],
  year: ["minute", "hour", "dayOfMonth", "month"],
} as const;

describe("PresetScheduleBuilder", () => {
  it("switches through the labelled type row and preserves the model on Custom", () => {
    const { changed, model } = renderBuilder("week");
    const types = within(screen.getByRole("group", { name: b.presetLabel }));
    expect(types.getAllByRole("radio").map(item => item.textContent)).toEqual(
      ["Hour", "Day", "Week", "Month", "Year", "Custom"],
    );
    expect(types.getByRole("radio", { name: b.presets.week, checked: true })).toBeVisible();
    fireEvent.click(radio(b.presets.week));
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(radio(b.presets.year));
    const year = switchPreset(model, "year");
    expect(changed).toHaveBeenLastCalledWith({ preset: "year", model: year });
    fireEvent.click(radio(b.presets.custom));
    expect(changed).toHaveBeenLastCalledWith({ preset: "custom", model: year });
    expect(screen.getAllByRole("combobox")).toHaveLength(5);
    expect(screen.getByText(b.dayHint)).toBeVisible();
  });

  for (const preset of Object.keys(fieldsByPreset) as Array<keyof typeof fieldsByPreset>) {
    it(`shows only the ${preset} grids and preserves the last selection`, () => {
      const { changed } = renderBuilder(preset, "0 9 * * 1");
      expect(document.querySelectorAll('[data-slot="toggle-group"].grid')).toHaveLength(fieldsByPreset[preset].length);
      for (const field of fieldsByPreset[preset]) {
        const group = grid(field);
        expect(group).toHaveClass("grid", /^grid-cols-/);
        if (field === "minute") expectFourRowsOfThree(group);
        expect(Number(group.dataset.spacing)).toBeGreaterThan(0);
        expect(group.style.getPropertyValue("--gap")).toBe(group.dataset.spacing);
        const single = field === "minute" && preset !== "hour";
        const selected = single
          ? within(group).getByRole("radio", { checked: true })
          : within(group).getByRole("button", { pressed: true });
        expect(selected).toHaveClass("data-[state=on]:bg-primary", "data-[state=on]:text-primary-foreground");
        fireEvent.click(selected);
        expect(changed).not.toHaveBeenCalled();
      }
      if (preset === "week") {
        expect(within(grid("dayOfWeek")).getAllByRole("button").map(item => item.textContent))
          .toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
      }
      const minutes = within(grid("minute"));
      fireEvent.click(minutes.getByRole(preset === "hour" ? "button" : "radio", { name: ":15" }));
      expect(changed).toHaveBeenCalledWith(expect.objectContaining({
        preset, model: expect.objectContaining({ minute: { kind: "values", values: preset === "hour" ? [0, 15] : [15] } }),
      }));
    });

    it(`clamps the ${preset} step and switches back to chosen values`, () => {
      renderBuilder(preset);
      const field = preset === "hour" ? "minute" : "hour";
      const max = field === "minute" ? 60 : 24;
      fireEvent.click(radio(b.everyN));
      const step = screen.getByRole("spinbutton", { name: b.stepLabel[field] });
      expect(screen.getByRole("group", { name: b.every[field] })).toBeVisible();
      expect(step).toHaveAttribute("min", "2");
      expect(step).toHaveAttribute("max", String(max));
      enter(step, "5");
      enter(step, "1");
      expect(step).toBeInvalid();
      expect(screen.getByRole("status")).toHaveTextContent("*/5");
      fireEvent.blur(step);
      expect(step).toHaveValue(2);
      enter(step, "115");
      expect(step).toHaveValue(115);
      fireEvent.blur(step);
      expect(step).toHaveValue(max);
      fireEvent.click(radio(b.chosen));
      expect(within(grid(field)).getByRole("button", { name: field === "hour" ? "09" : ":00", pressed: true })).toBeVisible();
      expect(screen.queryByRole("spinbutton")).toBeNull();
    });
  }
});

function mode(field: CronFieldName) {
  return screen.getByRole("combobox", { name: b.fields[field] });
}

async function choose(field: CronFieldName, kind: "values" | "every" | "any") {
  fireEvent.keyDown(mode(field), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: b[kind][field] }));
}

describe("Hour grid", () => {
  const labels = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));

  it.each(["en", "en-GB", "de", "ja"])("labels the buttons 00-23 in the %s locale", (locale) => {
    renderBuilder("custom", "0 9 * * *", locale);
    const buttons = within(grid("hour")).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(labels);
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(
      labels.map((label) => String(label === "09")),
    );
  });

  it("lays the hours out as a compact 6 by 4 grid", () => {
    renderBuilder("custom");
    expect(grid("hour")).toHaveClass("grid-cols-6", "max-w-64");
    expect(within(grid("hour")).getAllByRole("button")).toHaveLength(24);
  });

  it("toggles with the keyboard", async () => {
    const user = userEvent.setup();
    renderBuilder("custom", "0 9 * * *");
    within(grid("hour")).getByRole("button", { name: "09" }).focus();
    await user.keyboard("{ArrowRight}{ }");
    expect(within(grid("hour")).getByRole("button", { name: "10" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent("0 9,10 * * *");
  });

  it.each(["0 9 * * *", "0 0,12 * * 1", "0 9-17 * * 1-5", "30 8-10,14 * * *"])(
    "round-trips %s through a toggle and back",
    (cron) => {
      renderBuilder("custom", cron);
      expect(screen.getByRole("status")).toHaveTextContent(cron);
      const hours = within(grid("hour"));
      const target = hours.getAllByRole("button", { pressed: false })[0];
      fireEvent.click(target);
      expect(screen.getByRole("status")).not.toHaveTextContent(cron);
      fireEvent.click(hours.getByRole("button", { name: target.textContent ?? "" }));
      expect(screen.getByRole("status")).toHaveTextContent(cron);
    },
  );

  it("shows a stored */n hour step unchanged and returns to the chosen grid", async () => {
    renderBuilder("custom", "0 */6 * * *");
    expect(screen.getByRole("status")).toHaveTextContent("0 */6 * * *");
    expect(screen.getByLabelText(b.stepLabel.hour)).toHaveValue(6);
    await choose("hour", "values");
    expect(within(grid("hour")).getAllByRole("button", { pressed: true }).map((button) => button.textContent)).toEqual(["00"]);
  });
});

describe("Custom", () => {
  it("supports all five grids without allowing empty selections", () => {
    const { changed } = renderBuilder("custom", "0 9 1 1 *");
    for (const field of ["minute", "hour", "dayOfMonth", "month"] as const) {
      fireEvent.click(within(grid(field)).getByRole("button", { pressed: true }));
    }
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(within(grid("hour")).getByRole("button", { name: "14" }));
    fireEvent.click(within(grid("hour")).getByRole("button", { name: "09" }));
    expect(screen.getByRole("status")).toHaveTextContent("0 14 1 1 *");
  });

  it("covers steps, months and days of the month, and keeps the day fields exclusive", async () => {
    const { changed } = renderBuilder("custom", "0 9 * * 1");
    fireEvent.click(within(grid("dayOfWeek")).getByRole("button", { pressed: true }));
    expect(changed).not.toHaveBeenCalled();
    await choose("minute", "every");
    enter(screen.getByLabelText(b.stepLabel.minute), "15");
    await choose("hour", "any");
    await choose("month", "values");
    fireEvent.click(within(grid("month")).getByRole("button", { name: "Jun" }));
    await choose("dayOfMonth", "values");
    expect(mode("dayOfWeek")).toHaveTextContent(b.any.dayOfWeek);
    expect(screen.getByRole("status")).toHaveTextContent("*/15 * 1 1,6 *");
    await choose("dayOfWeek", "values");
    expect(mode("dayOfMonth")).toHaveTextContent(b.any.dayOfMonth);
  });

  it("keeps every mode while typing a step one key at a time", () => {
    renderBuilder("custom", "*/2 9 * * 1-5");
    const step = screen.getByLabelText(b.stepLabel.minute);
    expect(step).toHaveAttribute("min", "1");
    enter(step, "");
    expect(step).toHaveValue(null);
    enter(step, "1");
    expect(step).toBeValid();
    enter(step, "15");
    expect(mode("minute")).toHaveTextContent(b.every.minute);
    expect(screen.getByRole("status")).toHaveTextContent("*/15 9 * * 1-5");
  });

  it.each(["115", "0", ""])("blocks submit while showing %j and clamps on blur", (draft) => {
    renderBuilder("custom", "*/11 9 * * 1-5");
    const step = screen.getByLabelText(b.stepLabel.minute);
    enter(step, draft);
    expect(step.closest("form")!.checkValidity()).toBe(false);
    expect(screen.getByRole("status")).toHaveTextContent("*/11 9 * * 1-5");
    fireEvent.blur(step);
    expect(step).toHaveValue(draft === "115" ? 60 : 1);
  });

  it("shows and re-enters steps up to croner's field bounds", () => {
    renderBuilder("custom", "0 0 */31 */12 *");
    for (const field of ["dayOfMonth", "month"] as const) {
      const max = field === "month" ? 12 : 31;
      const step = screen.getByLabelText(b.stepLabel[field]);
      expect(step).toHaveValue(max);
      expect(step).toHaveAttribute("max", String(max));
      enter(step, "2");
      enter(step, String(max));
    }
    expect(screen.getByRole("status")).toHaveTextContent("0 0 */31 */12 *");
  });

  it("withField resets the other day field only when both would be restricted", () => {
    const parsed = parseCronModel("0 9 * * 1-5");
    if (!parsed.ok || !parsed.representable) throw new Error("expected a builder model");
    const { model } = parsed;
    expect(serializeCronModel(withField(model, "dayOfMonth", { kind: "values", values: [1] }))).toBe("0 9 1 * *");
    expect(serializeCronModel(withField(model, "month", { kind: "values", values: [1] }))).toBe("0 9 * 1 1-5");
    expect(serializeCronModel(withField(model, "dayOfWeek", { kind: "any" }))).toBe("0 9 * * *");
  });
});

const GRID_LABELS = Array.from({ length: 12 }, (_, i) => `:${String(i * 5).padStart(2, "0")}`);

function status() {
  return screen.getByRole("status").textContent;
}

function openAdd() {
  fireEvent.click(screen.getByRole("button", { name: b.minutes.add }));
  return screen.getByRole("spinbutton", { name: b.minutes.inputLabel });
}

function addMinute(text: string) {
  const input = screen.queryByRole("spinbutton", { name: b.minutes.inputLabel }) ?? openAdd();
  enter(input, text);
  fireEvent.keyDown(input, { key: "Enter" });
}

function chip(minute: number) {
  return screen.queryByRole("button", { name: b.minutes.remove.replace("{minute}", `:${String(minute).padStart(2, "0")}`) });
}

/** 12 buttons in a fixed 3-column grid with no breakpoint override = 4 rows of 3 at every width. */
function expectFourRowsOfThree(group: HTMLElement) {
  expect(group).toHaveClass("grid-cols-3");
  expect(group.className.match(/(?:^|\s)(?:\S+:)?grid-cols-\S+/g)).toHaveLength(1);
  expect(group.children).toHaveLength(12);
}

describe("Layout", () => {
  const timeRow = () => document.querySelector<HTMLElement>('[data-slot="schedule-time-fields"]')!;
  const units = (element: Element, prefix: string) =>
    Number([...element.classList].find((name) => name.startsWith(prefix))!.slice(prefix.length));

  for (const preset of ["day", "week", "month", "year", "custom"] as const) {
    it(`puts the ${preset} minutes and hours in one wrapping row`, () => {
      renderBuilder(preset);
      const row = timeRow();
      expect(row).toHaveClass("flex", "flex-wrap");
      const items = [...row.children];
      expect(items).toHaveLength(2);
      expect(items[0]).toContainElement(grid("minute"));
      expect(items[1]).toContainElement(grid("hour"));
      // min-w-0 lets a wrapped grid shrink on narrow dialogs instead of scrolling sideways.
      for (const item of items) expect(item).toHaveClass("min-w-0");
      const needed = units(items[0], "basis-") + units(items[1], "basis-") + units(row, "gap-x-");
      const builder = screen.getByRole("group", { name: b.presetLabel }).parentElement!;
      expect(needed).toBeLessThanOrEqual(units(builder, "max-w-"));
    });
  }

  it.each([
    ["week", "0 9 * * 1-5", ["dayOfWeek"]],
    ["year", "0 9 1 1 *", ["dayOfMonth", "month"]],
    ["custom", "0 9 1 1 *", ["dayOfMonth", "month"]],
    ["custom", "0 9 * * 1-5", ["dayOfWeek"]],
  ] as const)("stacks the other %s grids of %s below the row", (preset, cron, fields) => {
    renderBuilder(preset, cron);
    let above: HTMLElement = timeRow();
    for (const field of fields) {
      expect(timeRow()).not.toContainElement(grid(field));
      expect(above.compareDocumentPosition(grid(field)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      above = grid(field);
    }
  });

  it("shows minutes alone in the Hour preset", () => {
    renderBuilder("hour");
    expect(timeRow().children).toHaveLength(1);
    expect(timeRow()).toContainElement(grid("minute"));
  });

  it("keeps the hour step next to the minutes", () => {
    renderBuilder("day", "7 */6 * * *");
    expect(timeRow()).toContainElement(grid("minute"));
    expect(timeRow()).toContainElement(screen.getByLabelText(b.stepLabel.hour));
  });
});

describe("MinuteGrid", () => {
  for (const preset of Object.keys(fieldsByPreset) as Array<keyof typeof fieldsByPreset>) {
    it(`shows only 00, 05 ... 55 in the ${preset} preset`, () => {
      renderBuilder(preset, "0 9 * * 1");
      const items = within(grid("minute")).getAllByRole(preset === "hour" ? "button" : "radio");
      expect(items.map(item => item.textContent)).toEqual(GRID_LABELS);
    });
  }

  it("shows only the 5-minute grid in Custom", () => {
    renderBuilder("custom", "0 9 * * 1");
    expectFourRowsOfThree(grid("minute"));
    expect(within(grid("minute")).getAllByRole("button").map(item => item.textContent)).toEqual(GRID_LABELS);
  });

  it("adds off-grid minutes as removable chips after the grid and keeps Enter from submitting the form", () => {
    renderBuilder("hour", "0 * * * *");
    const input = openAdd();
    enter(input, "7");
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    expect(status()).toBe("0,7 * * * *");
    expect(chip(7)).toBeVisible();
    expect(grid("minute").compareDocumentPosition(chip(7)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input).toHaveValue(null);
    enter(input, "22");
    fireEvent.click(screen.getByRole("button", { name: b.minutes.confirm }));
    expect(status()).toBe("0,7,22 * * * *");
    fireEvent.click(chip(7)!);
    expect(status()).toBe("0,22 * * * *");
    expect(chip(7)).toBeNull();
  });

  it.each(["60", "100", "-1", "7.5", "", "abc", "1e1", "+7", "1e999", "007", "99999999999999999999"])("rejects %j without changing the model", (text) => {
    const { changed } = renderBuilder("hour", "0 * * * *");
    addMinute(text);
    expect(changed).not.toHaveBeenCalled();
    expect(status()).toBe("0 * * * *");
    expect(screen.getByRole("alert")).toHaveTextContent(b.minutes.invalid);
    expect(screen.getByRole("spinbutton", { name: b.minutes.inputLabel })).toBeInvalid();
  });

  it.each(["7", "0"])("rejects the already chosen minute %j", (text) => {
    const { changed } = renderBuilder("hour", "0,7 * * * *");
    addMinute(text);
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(b.minutes.invalid);
  });

  it("clears the rejection once the draft changes", () => {
    renderBuilder("hour", "0 * * * *");
    addMinute("60");
    expect(screen.getByRole("alert")).toBeVisible();
    enter(screen.getByRole("spinbutton", { name: b.minutes.inputLabel }), "6");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads a two-digit leading zero as the same minute", () => {
    renderBuilder("hour", "0 * * * *");
    addMinute("07");
    expect(status()).toBe("0,7 * * * *");
  });

  it("does not block saving with a rejected draft left in the input", () => {
    renderBuilder("hour", "0 * * * *");
    addMinute("75");
    expect(screen.getByRole("spinbutton", { name: b.minutes.inputLabel }).closest("form")!.checkValidity()).toBe(true);
  });

  it("ignores Enter while an IME composition is active", () => {
    renderBuilder("hour", "0 * * * *");
    const input = openAdd();
    enter(input, "7");
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(status()).toBe("0 * * * *");
  });

  it("adds and removes an off-grid minute in Custom", () => {
    renderBuilder("custom", "0 9 * * 1");
    addMinute("7");
    expect(status()).toBe("0,7 9 * * 1");
    fireEvent.click(chip(7)!);
    expect(status()).toBe("0 9 * * 1");
  });

  it("selects the grid button when the typed minute is on the grid", () => {
    renderBuilder("hour", "0 * * * *");
    addMinute("15");
    expect(status()).toBe("0,15 * * * *");
    expect(within(grid("minute")).getByRole("button", { name: ":15", pressed: true })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  });

  it("keeps chips when grid buttons are toggled and falls back to :00 when the last minute is removed", () => {
    renderBuilder("hour", "0,7 * * * *");
    fireEvent.click(within(grid("minute")).getByRole("button", { name: ":00" }));
    expect(status()).toBe("7 * * * *");
    fireEvent.click(chip(7)!);
    expect(status()).toBe("0 * * * *");
  });

  it("replaces the selection with an off-grid minute in single-select presets", () => {
    renderBuilder("day", "30 9 * * *");
    addMinute("7");
    expect(status()).toBe("7 9 * * *");
    expect(within(grid("minute")).queryByRole("radio", { checked: true })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: b.minutes.inputLabel })).toBeNull();
    addMinute("22");
    expect(status()).toBe("22 9 * * *");
    expect(chip(7)).toBeNull();
    fireEvent.click(within(grid("minute")).getByRole("radio", { name: ":45" }));
    expect(status()).toBe("45 9 * * *");
    expect(chip(22)).toBeNull();
    addMinute("3");
    fireEvent.click(chip(3)!);
    expect(status()).toBe("0 9 * * *");
  });

  it("treats the typed minute as a no-op when it is already the single choice", () => {
    const { changed } = renderBuilder("day", "30 9 * * *");
    addMinute("30");
    expect(changed).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: b.minutes.inputLabel })).toBeNull();
  });

  it.each(["60", "7.5", "abc"])("rejects %j in a single-select preset", (text) => {
    const { changed } = renderBuilder("day", "30 9 * * *");
    addMinute(text);
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeVisible();
    expect(within(grid("minute")).getByRole("radio", { name: ":30", checked: true })).toBeVisible();
  });

  it("starts with a closed input when the preset changes", () => {
    renderBuilder("hour", "0 * * * *");
    openAdd();
    fireEvent.click(radio(b.presets.day));
    expect(screen.queryByRole("spinbutton", { name: b.minutes.inputLabel })).toBeNull();
  });

  it("keeps the Every N control for */n minute steps", () => {
    renderBuilder("hour", "*/7 * * * *");
    expect(screen.getByRole("spinbutton", { name: b.stepLabel.minute })).toHaveValue(7);
    expect(screen.queryByRole("button", { name: b.minutes.add })).toBeNull();
  });
});

describe("cron round trip through the builder", () => {
  it.each([
    "7 * * * *",
    "0,7,22 * * * *",
    "5,10,15 * * * *",
    "*/15 * * * *",
    "*/7 * * * *",
    "7 9 * * 1",
    "22 9 * * *",
    "0 0 1 * *",
    "13 14 15 6 *",
    "0,7 9 * * *",
    "*/7 9 * * 1-5",
    "7,13 9-17 * * 1-5",
  ])("opens %j unchanged and re-saves the same string", (cron) => {
    const parsed = parseCronModel(cron);
    if (!parsed.ok || !parsed.representable) throw new Error("expected a builder model");
    const { changed } = renderBuilder(detectPreset(parsed.model), cron);
    expect(changed).not.toHaveBeenCalled();
    expect(status()).toBe(cron);
    for (const minute of parsed.model.minute.kind === "values" ? parsed.model.minute.values : []) {
      if (minute % 5) expect(chip(minute)).toBeVisible();
    }
  });

  it.each(["7 * * * *", "0,7,22 * * * *", "*/15 * * * *", "0,7 9 * * 1"])("keeps %j through Custom", (cron) => {
    renderBuilder("custom", cron);
    expect(status()).toBe(cron);
  });
});
