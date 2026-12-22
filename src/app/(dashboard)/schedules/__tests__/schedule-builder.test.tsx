// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCronModel, serializeCronModel, type CronFieldName, type CronModel } from "@/lib/cron-model";
import { switchPreset, type SchedulePreset } from "@/lib/cron-presets";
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

  it("keeps the compact 8 and 12 column layout", () => {
    renderBuilder("custom");
    expect(grid("hour")).toHaveClass("grid-cols-8", "sm:grid-cols-12");
    expect(within(grid("hour")).getByRole("button", { name: "00" })).toHaveClass("h-6");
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
