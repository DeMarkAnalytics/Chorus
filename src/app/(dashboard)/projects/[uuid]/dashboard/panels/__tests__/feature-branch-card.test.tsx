// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../../messages/en.json";
import ja from "../../../../../../../../messages/ja.json";
import ko from "../../../../../../../../messages/ko.json";
import zh from "../../../../../../../../messages/zh.json";
import { FeatureBranchCard } from "../feature-branch-card";

type Props = ComponentProps<typeof FeatureBranchCard>;
type Branch = Props["featureBranch"];
const text = en.ideaTracker.featureBranch;
const branch = (over: Partial<Branch> = {}): Branch => ({
  enabled: false, childDefault: null, source: "project", theme: null, choice: null, setByType: null, fixed: false, ...over,
});
const fromTheme = { source: "theme", theme: { uuid: "theme-1", title: "Release <2>" } } as const;

function renderCard(featureBranch: Partial<Branch> = {}, over: Partial<Props> = {}, messages: typeof en = en, locale = "en") {
  const props: Props = { featureBranch: branch(featureBranch), canEdit: true, saving: undefined, onChange: vi.fn(), ...over };
  const onError = vi.fn();
  render(
    <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
      <FeatureBranchCard {...props} />
    </NextIntlClientProvider>,
  );
  return { props, onError };
}
const card = () => screen.getByTestId("feature-branch-card");
const option = (name: string) => screen.getByRole("radio", { name });
const selected = () => screen.getAllByRole("radio").filter((item) => item.getAttribute("aria-checked") === "true").map((item) => item.textContent);

afterEach(cleanup);

describe("FeatureBranchCard", () => {
  it.each([
    ["on, from the project", { enabled: true }, "On, from the project"],
    ["off, from the project", {}, "Off, from the project"],
    ["on, from a theme", { enabled: true, ...fromTheme }, "On, from the theme Release <2>"],
    ["off, from a theme", fromTheme, "Off, from the theme Release <2>"],
  ] as const)("shows a default that is %s", (_label, over, line) => {
    renderCard(over);
    expect(screen.getByRole("group", { name: text.label })).toHaveAccessibleDescription(`${text.description} ${line}`);
    expect(selected()).toEqual([text.default]);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it.each([
    [true, "user", text.on, text.setBy.person],
    [false, "agent", text.off, text.setBy.agent],
  ] as const)("shows the own choice %s, set by %s", (choice, setByType, label, line) => {
    renderCard({ enabled: choice, source: "idea", choice, setByType });
    expect(selected()).toEqual([label]);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it("shows on a theme what its child ideas get, also when the theme once started work itself", () => {
    renderCard({ enabled: false, childDefault: true, fixed: true });
    expect(selected()).toEqual([text.default]);
    expect(screen.getByText("On, from the project")).toBeInTheDocument();
    expect(screen.getByText(text.themeDescription)).toBeInTheDocument();
    expect(screen.queryByText(text.description)).not.toBeInTheDocument();
    expect(screen.queryByText(text.fixed)).not.toBeInTheDocument();
  });

  it.each([
    ["an own choice", { enabled: true, source: "idea", choice: true, setByType: "user" }, text.on],
    ["a value from the default", { enabled: false, source: "started" }, text.off],
  ] as const)("shows %s as fixed once work has started", (_label, over, state) => {
    renderCard({ ...over, fixed: true });
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByText(state)).toHaveAttribute("data-slot", "badge");
    expect(screen.getByText(text.fixed)).toBeInTheDocument();
  });

  it.each([
    ["a default", { enabled: true, ...fromTheme }, text.on, "On, from the theme Release <2>"],
    ["a person's choice", { choice: false, source: "idea", setByType: "user" }, text.off, text.setByReadOnly.person],
    ["an agent's choice", { enabled: true, choice: true, source: "idea", setByType: "agent" }, text.on, text.setByReadOnly.agent],
    ["a theme's default", { childDefault: true, choice: true, source: "idea", setByType: "user" }, text.on, text.setByReadOnly.person],
  ] as const)("shows %s without a control to someone who may not edit", (_label, over, state, line) => {
    renderCard(over, { canEdit: false });
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByText(state)).toHaveAttribute("data-slot", "badge");
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it("changes by keyboard, and ignores the selected value", async () => {
    const user = userEvent.setup();
    const { props } = renderCard({ choice: true, enabled: true, source: "idea", setByType: "agent" });
    await user.tab();
    expect(option(text.on)).toHaveFocus();
    await user.keyboard(" ");
    expect(props.onChange).not.toHaveBeenCalled();
    await user.keyboard("{ArrowRight}{Enter}");
    expect(props.onChange).toHaveBeenLastCalledWith(false);
    await user.click(option(text.default));
    expect(props.onChange).toHaveBeenLastCalledWith(null);
  });

  it("shows the choice that is being saved, keeps the focus and takes no second change", async () => {
    const user = userEvent.setup();
    const { props } = renderCard({ choice: true, enabled: true, source: "idea", setByType: "agent" }, { saving: false });
    expect(selected()).toEqual([text.off]);
    expect(screen.getByText(text.setBy.person)).toBeInTheDocument();
    expect(option(text.on)).toBeEnabled();
    await user.click(option(text.on));
    expect(props.onChange).not.toHaveBeenCalled();
    cleanup();
    renderCard({ choice: true, enabled: true, source: "idea", setByType: "user" }, { saving: null });
    expect(selected()).toEqual([text.default]);
    expect(screen.getByText(text.saving)).toBeInTheDocument();
  });

  it("shows a value that became fixed while a change was saving", () => {
    renderCard({ enabled: true, source: "started", fixed: true }, { saving: false });
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByText(text.on)).toHaveAttribute("data-slot", "badge");
    expect(screen.getByText(text.fixed)).toBeInTheDocument();
  });

  it.each(Object.entries({ en, zh, ja, ko }))("has every text in %s", (locale, messages) => {
    const all = messages as typeof en;
    const own = all.ideaTracker.featureBranch;
    const line = (template: string, state: string) => template.replace("{state}", state).replace("{title}", "Release <2>");
    const cases: [Partial<Branch>, Partial<Props>, string[]][] = [
      [{ enabled: true }, {}, [own.label, own.default, own.on, own.off, own.description, line(own.fromProject, own.on)]],
      [{ childDefault: false, ...fromTheme }, {}, [own.themeDescription, line(own.fromTheme, own.off)]],
      [{ choice: true, setByType: "user" }, {}, [own.setBy.person]],
      [{ choice: true, setByType: "agent" }, {}, [own.setBy.agent]],
      [{ choice: true, setByType: "user" }, { canEdit: false }, [own.setByReadOnly.person]],
      [{ choice: true, setByType: "agent" }, { canEdit: false }, [own.setByReadOnly.agent]],
      [{ choice: true, setByType: "agent" }, { saving: null }, [own.saving]],
      [{ fixed: true }, {}, [own.fixed]],
    ];
    for (const [featureBranch, over, expected] of cases) {
      const { onError } = renderCard(featureBranch, over, all, locale);
      for (const value of [...expected, all.featureBranch.notFollowedYet]) expect(card()).toHaveTextContent(value);
      expect(onError).not.toHaveBeenCalled();
      cleanup();
    }
  });
});
