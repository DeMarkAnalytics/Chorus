// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";
import { ProjectBranchSettings } from "../project-branch-settings";

function renderSection(over: { featureBranchPerIdea?: boolean; disabled?: boolean } = {}, messages: typeof en = en, locale = "en") {
  const onChange = vi.fn();
  const onError = vi.fn();
  render(
    <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
      <ProjectBranchSettings featureBranchPerIdea={false} disabled={false} onChange={onChange} {...over} />
    </NextIntlClientProvider>,
  );
  return { onChange, onError };
}

afterEach(cleanup);

describe("ProjectBranchSettings", () => {
  it.each(Object.entries({ en, zh, ja, ko }))("has a labelled switch and says that agents don't follow it yet, in %s", (locale, messages) => {
    const { onError } = renderSection({ featureBranchPerIdea: true }, messages as typeof en, locale);
    const text = (messages as typeof en).projectSettings.branches;
    const toggle = screen.getByRole("switch", { name: text.label });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(`${text.description} ${(messages as typeof en).featureBranch.notFollowedYet}`);
    expect(screen.getByRole("heading", { name: text.title })).toBeInTheDocument();
    expect(onError).not.toHaveBeenCalled();
  });

  it("changes by keyboard", async () => {
    const user = userEvent.setup();
    const { onChange } = renderSection();
    await user.tab();
    expect(screen.getByRole("switch")).toHaveFocus();
    await user.keyboard(" ");
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("shows the value but can't be changed when disabled", async () => {
    const { onChange } = renderSection({ featureBranchPerIdea: true, disabled: true });
    expect(screen.getByRole("switch")).toBeChecked();
    expect(screen.getByRole("switch")).toBeDisabled();
    await userEvent.setup().click(screen.getByRole("switch"));
    expect(onChange).not.toHaveBeenCalled();
  });
});
