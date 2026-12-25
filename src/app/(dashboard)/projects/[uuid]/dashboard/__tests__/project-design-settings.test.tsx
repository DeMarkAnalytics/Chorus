// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";
import { ProjectDesignSettings } from "../project-design-settings";

type Props = ComponentProps<typeof ProjectDesignSettings>;
const text = en.projectSettings.design;
const marvin = { uuid: "agent-marvin", name: "Marvin" };
const options = (over: Partial<NonNullable<Props["options"]>> = {}): NonNullable<Props["options"]> => ({
  requireDesign: true, designerAgent: marvin, designerCandidates: [marvin, { uuid: "agent-homer", name: "Homer" }], designPluginEnabled: true, ...over,
});

function renderSection(over: Partial<Props> = {}, messages: typeof en = en, locale = "en") {
  const props: Props = {
    options: options(), requireDesign: true, designerAgentUuid: marvin.uuid, disabled: false, saveError: null,
    onRequireDesignChange: vi.fn(), onDesignerChange: vi.fn(), ...over,
  };
  const onError = vi.fn();
  render(
    <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
      <ProjectDesignSettings {...props} />
    </NextIntlClientProvider>,
  );
  return { props, onError };
}
const toggle = () => screen.getByRole("switch", { name: text.requireLabel });
const select = () => screen.getByRole("combobox", { name: text.designer });

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
});
afterEach(cleanup);

describe("ProjectDesignSettings", () => {
  it("shows the setting on with its designer, and reports a change of the switch", () => {
    const { props } = renderSection();
    expect(screen.getByRole("heading", { name: text.title })).toBeInTheDocument();
    expect(toggle()).toBeChecked();
    expect(toggle()).toBeEnabled();
    expect(select()).toBeEnabled();
    expect(select()).toHaveTextContent("Marvin");
    expect(screen.getByText(text.designerHint)).toBeInTheDocument();
    expect(screen.queryByTestId("design-no-plugin")).not.toBeInTheDocument();
    expect(screen.queryByTestId("design-no-designer")).not.toBeInTheDocument();

    fireEvent.click(toggle());
    expect(props.onRequireDesignChange).toHaveBeenCalledWith(false);
  });

  it("keeps the designer visible but disabled while the setting is off", () => {
    renderSection({ options: options({ requireDesign: false }), requireDesign: false });
    expect(toggle()).not.toBeChecked();
    expect(toggle()).toBeEnabled();
    expect(select()).toBeDisabled();
    expect(select()).toHaveTextContent("Marvin");
    expect(screen.queryByTestId("design-no-designer")).not.toBeInTheDocument();
  });

  it("disables the switch with a reason and a link while no design plugin is enabled", () => {
    renderSection({ options: options({ requireDesign: false, designerAgent: null, designPluginEnabled: false }), requireDesign: false, designerAgentUuid: "" });
    expect(toggle()).toBeDisabled();
    const reason = screen.getByTestId("design-no-plugin");
    expect(reason).toHaveTextContent(text.noPlugin);
    expect(toggle().getAttribute("aria-describedby")).toContain(reason.id);
    expect(screen.getByRole("link", { name: text.pluginLink })).toHaveAttribute("href", "/settings/design-plugins");
    expect(select()).toHaveTextContent(text.designerPlaceholder);
  });

  it("lets a setting that is on be turned off, and put back before saving, after its plugin was disabled", () => {
    const stored = options({ designPluginEnabled: false });
    renderSection({ options: stored });
    expect(toggle()).toBeChecked();
    expect(toggle()).toBeEnabled();
    expect(screen.getByTestId("design-no-plugin")).toBeInTheDocument();
    cleanup();
    renderSection({ options: stored, requireDesign: false });
    expect(toggle()).toBeEnabled();
  });

  it("warns when the setting is on with no designer, without blocking", () => {
    renderSection({ options: options({ designerAgent: null }), designerAgentUuid: "" });
    expect(screen.getByTestId("design-no-designer")).toHaveTextContent(text.noDesigner);
    expect(toggle()).toBeEnabled();
    expect(select()).toBeEnabled();
  });

  it("still names a stored designer that is no longer a candidate", () => {
    renderSection({ options: options({ designerCandidates: [] }) });
    expect(select()).toHaveTextContent("Marvin");
  });

  it("is read-only when locked, and while the options are not loaded", () => {
    renderSection({ disabled: true });
    expect(toggle()).toBeDisabled();
    expect(select()).toBeDisabled();
    cleanup();
    renderSection({ options: null, requireDesign: false, designerAgentUuid: "" });
    expect(toggle()).toBeDisabled();
    expect(select()).toBeDisabled();
    expect(screen.queryByTestId("design-no-plugin")).not.toBeInTheDocument();
  });

  it.each([
    ["design_plugin_disabled", text.pluginDisabledOnSave],
    ["designer_not_eligible", text.designerNotEligible],
  ] as const)("says why a save was refused: %s", (saveError, message) => {
    renderSection({ saveError });
    expect(screen.getByRole("alert")).toHaveTextContent(message);
  });

  it.each(Object.entries({ en, zh, ja, ko }))("has every text in %s", (locale, messages) => {
    const { onError } = renderSection(
      { options: options({ designerAgent: null, designPluginEnabled: false }), designerAgentUuid: "", saveError: "design_plugin_disabled" },
      messages as typeof en, locale,
    );
    const design = (messages as typeof en).projectSettings.design;
    for (const key of ["title", "description", "requireLabel", "requireDescription", "designer", "designerHint", "noPlugin", "pluginLink", "noDesigner", "pluginDisabledOnSave"] as const) {
      expect(screen.getByTestId("project-design-settings")).toHaveTextContent(design[key]);
    }
    expect(onError).not.toHaveBeenCalled();
  });
});
