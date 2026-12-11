// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";
import { ViewModeToggle, type ViewModeToggleProps } from "../view-mode-toggle";

function renderToggle(props: Partial<ViewModeToggleProps> = {}, locale = "en", messages: object = en) {
  const onChange = props.onChange ?? vi.fn();
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <ViewModeToggle value="list" {...props} onChange={onChange} />
    </NextIntlClientProvider>,
  );
  return onChange;
}

afterEach(cleanup);

describe("ViewModeToggle", () => {
  it("renders a labelled group with List and Grid buttons, hidden below md", () => {
    renderToggle();
    const group = screen.getByRole("group", { name: "View" });
    expect(group).toHaveClass("hidden", "md:flex");
    expect(screen.getByRole("button", { name: "List" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Grid" })).toBeInTheDocument();
  });

  it("marks only the active mode with aria-pressed and the active style", () => {
    renderToggle({ value: "grid" });
    const list = screen.getByRole("button", { name: "List" });
    const grid = screen.getByRole("button", { name: "Grid" });
    expect(grid).toHaveAttribute("aria-pressed", "true");
    expect(grid).toHaveClass("bg-secondary", "text-primary");
    expect(list).toHaveAttribute("aria-pressed", "false");
    expect(list).not.toHaveClass("bg-secondary");
  });

  it("calls onChange with the clicked mode", () => {
    const onChange = renderToggle();
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    expect(onChange).toHaveBeenLastCalledWith("grid");
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(onChange).toHaveBeenLastCalledWith("list");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("uses caller-supplied labels over the common namespace", () => {
    renderToggle({ labels: { group: "Schedules view", list: "Table", grid: "Cards" } });
    expect(screen.getByRole("group", { name: "Schedules view" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Table" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cards" })).toBeInTheDocument();
  });

  it.each([
    ["ja", ja, "表示", "リスト", "グリッド"],
    ["ko", ko, "보기", "목록", "그리드"],
    ["zh", zh, "视图", "列表", "网格"],
  ])("reads its default labels from common in %s", (locale, messages, group, list, grid) => {
    renderToggle({}, locale, messages);
    expect(screen.getByRole("group", { name: group })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: list })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: grid })).toBeInTheDocument();
  });
});
