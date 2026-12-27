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
  const props: Props = {
    featureBranch: branch(featureBranch), branchName: null, canEdit: true, saving: undefined, onChange: vi.fn(), onSaveName: vi.fn(async () => true), ...over,
  };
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

describe("branch name", () => {
  const nameText = text.name;
  const named = (over: Partial<NonNullable<Props["branchName"]>> = {}) => ({ name: "idea/3f9c2a1b-csv", source: "suggested" as const, fixed: false, ...over });
  const ON = { enabled: true };
  const input = () => screen.getByRole("textbox", { name: nameText.label });
  const button = (name: string) => screen.getByRole("button", { name });
  const openForm = async (over: Partial<Props> = {}) => {
    const { props } = renderCard(ON, { branchName: named(), ...over });
    await userEvent.click(button(nameText.edit));
    return props.onSaveName;
  };
  const retype = async (value: string) => {
    await userEvent.clear(input());
    await userEvent.type(input(), value);
  };

  it("shows none without a feature branch, and none on a theme", () => {
    renderCard();
    expect(screen.queryByText(nameText.label)).not.toBeInTheDocument();
    cleanup();
    renderCard({ enabled: true, childDefault: true, fixed: true }, { branchName: named({ fixed: true }) });
    expect(screen.queryByText(nameText.label)).not.toBeInTheDocument();
  });

  it.each([
    ["a suggestion", named(), true, nameText.suggested],
    ["a person's name", named({ source: "person" }), true, nameText.setBy.person],
    ["an agent's name", named({ source: "agent" }), true, nameText.setBy.agent],
    ["a person's name to a viewer", named({ source: "person" }), false, nameText.setByReadOnly.person],
    ["an agent's name to a viewer", named({ source: "agent" }), false, nameText.setByReadOnly.agent],
    ["a name fixed by a start", named({ source: "agent", fixed: true }), true, nameText.fixed, true],
    ["a name fixed by a recorded branch", named({ source: "agent", fixed: true }), true, nameText.fixedByRecord],
  ])("shows %s", (_label, branchName, canEdit, line, workStarted = false) => {
    renderCard({ ...ON, fixed: workStarted }, { branchName, canEdit });
    expect(screen.getByText(branchName.name)).toBeInTheDocument();
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(button(en.branches.copyBranch)).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: nameText.edit })).toHaveLength(canEdit && !branchName.fixed ? 1 : 0);
  });

  it("copies the name", async () => {
    const user = userEvent.setup();
    renderCard(ON, { branchName: named() });
    await user.click(button(en.branches.copyBranch));
    expect(await navigator.clipboard.readText()).toBe("idea/3f9c2a1b-csv");
  });

  it("saves a changed name, and gives the focus back to the pencil", async () => {
    const onSave = await openForm();
    expect(input()).toHaveFocus();
    expect(input()).toHaveValue("idea/3f9c2a1b-csv");
    await retype(" feat/csv{Enter}");
    expect(onSave).toHaveBeenCalledExactlyOnceWith("feat/csv");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(button(nameText.edit)).toHaveFocus();
  });

  it.each([
    ["idea/3f9c2a1b bulk export!", nameText.errors.characters], ["a..b", nameText.errors.invalid],
    ["main", nameText.errors.reserved], ["Release/1.2", nameText.errors.reserved], ["chorus-task/x", nameText.errors.reserved], ["idea", nameText.errors.reserved],
  ])("refuses %j without asking the server", async (value, message) => {
    const onSave = await openForm();
    await retype(value);
    await userEvent.click(button(en.common.save));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(input()).toHaveAccessibleDescription(message);
    expect(input()).toHaveAttribute("aria-invalid", "true");
    expect(input()).toHaveFocus();
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.type(input(), "x");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each(["suggested", "agent"] as const)("saves an unchanged name (%s) as the person's own", async (source) => {
    const onSave = await openForm({ branchName: named({ source }) });
    await userEvent.click(button(en.common.save));
    expect(onSave).toHaveBeenCalledExactlyOnceWith("idea/3f9c2a1b-csv");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("Cancel and a person's unchanged name save nothing, and an empty name can't be saved", async () => {
    const onSave = await openForm({ branchName: named({ source: "person" }) });
    await userEvent.clear(input());
    expect(button(en.common.save)).toBeDisabled();
    await userEvent.type(input(), "x{Enter}");
    expect(onSave).toHaveBeenCalledTimes(1);
    await userEvent.click(button(nameText.edit));
    await retype("other");
    await userEvent.click(button(en.common.cancel));
    expect(button(nameText.edit)).toHaveFocus();
    await userEvent.click(button(nameText.edit));
    expect(input()).toHaveValue("idea/3f9c2a1b-csv");
    await userEvent.click(button(en.common.save));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("goes back to the suggestion with null", async () => {
    const onSave = await openForm({ branchName: named({ source: "person" }) });
    await userEvent.click(button(nameText.useSuggestion));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(null);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("keeps what was typed when it was not saved", async () => {
    await openForm({ onSaveName: vi.fn(async () => false) });
    await retype("feat/csv{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(nameText.errors.notSaved);
    expect(input()).toHaveValue("feat/csv");
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as [string, typeof en][])("has every text in %s", async (locale, messages) => {
    const t = messages.ideaTracker.featureBranch.name;
    renderCard(ON, { branchName: named() }, messages, locale);
    expect(card()).toHaveTextContent(t.suggested);
    cleanup();
    renderCard(ON, { branchName: named({ fixed: true }) }, messages, locale);
    expect(card()).toHaveTextContent(t.fixedByRecord);
    cleanup();
    const { onError } = renderCard(ON, { branchName: named(), onSaveName: vi.fn(async () => false) }, messages, locale);
    await userEvent.click(button(t.edit));
    for (const label of [messages.common.save, messages.common.cancel, t.useSuggestion]) expect(button(label)).toBeInTheDocument();
    for (const [value, message] of [["a b", t.errors.characters], ["a..b", t.errors.invalid], ["ab", t.errors.notSaved]]) {
      await userEvent.clear(screen.getByRole("textbox", { name: t.label }));
      await userEvent.type(screen.getByRole("textbox", { name: t.label }), `${value}{Enter}`);
      expect(screen.getByRole("alert")).toHaveTextContent(message);
    }
    expect(onError).not.toHaveBeenCalled();
  });
});
