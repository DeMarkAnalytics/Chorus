// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../../messages/en.json";
import ja from "../../../../../../../../messages/ja.json";
import ko from "../../../../../../../../messages/ko.json";
import zh from "../../../../../../../../messages/zh.json";
import { IncludesUiCard } from "../includes-ui-card";

type Props = ComponentProps<typeof IncludesUiCard>;
const text = en.ideaTracker.includesUi;

function renderCard(over: Partial<Props> = {}, messages: typeof en = en, locale = "en") {
  const props: Props = { includesUi: null, setByType: null, canEdit: true, saving: false, onChange: vi.fn(), ...over };
  const onError = vi.fn();
  render(
    <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
      <IncludesUiCard {...props} />
    </NextIntlClientProvider>,
  );
  return { props, onError };
}
const option = (name: string) => screen.getByRole("radio", { name });
const selected = () => screen.getAllByRole("radio").filter((item) => item.getAttribute("aria-checked") === "true").map((item) => item.textContent);

afterEach(cleanup);

describe("IncludesUiCard", () => {
  it("offers Not set, Yes and No, with Not set selected and nobody named while there is no answer", () => {
    renderCard();
    expect(screen.getByRole("group", { name: text.label })).toBeInTheDocument();
    expect(selected()).toEqual([text.unset]);
    expect(screen.getByText(text.description)).toBeInTheDocument();
    expect(screen.queryByText(text.setBy.agent)).not.toBeInTheDocument();
    expect(screen.queryByText(text.setBy.person)).not.toBeInTheDocument();
  });

  it.each([
    [true, "agent", text.yes, text.setBy.agent],
    [false, "user", text.no, text.setBy.person],
  ] as const)("shows %s set by %s", (includesUi, setByType, label, setBy) => {
    renderCard({ includesUi, setByType });
    expect(selected()).toEqual([label]);
    expect(screen.getByText(setBy)).toBeInTheDocument();
  });

  it("reports Yes, No and a return to Not set, and ignores a press on the selected value", () => {
    const { props } = renderCard({ includesUi: true, setByType: "agent" });
    fireEvent.click(option(text.no));
    expect(props.onChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(option(text.unset));
    expect(props.onChange).toHaveBeenLastCalledWith(null);
    fireEvent.click(option(text.yes));
    expect(props.onChange).toHaveBeenCalledTimes(2);
    cleanup();
    const unset = renderCard();
    fireEvent.click(option(text.yes));
    expect(unset.props.onChange).toHaveBeenLastCalledWith(true);
  });

  it("is disabled while a change is saving", () => {
    renderCard({ saving: true });
    for (const item of screen.getAllByRole("radio")) expect(item).toBeDisabled();
  });

  it.each([
    [null, null, text.unset, null],
    [true, "agent", text.yes, text.setByReadOnly.agent],
    [false, "user", text.no, text.setByReadOnly.person],
  ] as const)("shows a badge instead of the control without edit rights: %s", (includesUi, setByType, label, setBy) => {
    renderCard({ includesUi, setByType, canEdit: false });
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByText(label)).toHaveAttribute("data-slot", "badge");
    if (setBy) expect(screen.getByText(setBy)).toBeInTheDocument();
    expect(screen.queryByText(text.setBy.agent)).not.toBeInTheDocument();
    expect(screen.queryByText(text.setBy.person)).not.toBeInTheDocument();
  });

  it.each(Object.entries({ en, zh, ja, ko }))("has every text in %s", (locale, messages) => {
    const card = (messages as typeof en).ideaTracker.includesUi;
    const editable = renderCard({ includesUi: true, setByType: "user" }, messages as typeof en, locale);
    for (const value of [card.label, card.unset, card.yes, card.no, card.description, card.setBy.person]) {
      expect(screen.getByTestId("includes-ui-card")).toHaveTextContent(value);
    }
    cleanup();
    const readOnly = renderCard({ includesUi: false, setByType: "agent", canEdit: false }, messages as typeof en, locale);
    expect(screen.getByTestId("includes-ui-card")).toHaveTextContent(card.setByReadOnly.agent);
    expect(editable.onError).not.toHaveBeenCalled();
    expect(readOnly.onError).not.toHaveBeenCalled();
  });
});
