// @vitest-environment jsdom

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";
import ja from "../../../../../../../../messages/ja.json";
import ko from "../../../../../../../../messages/ko.json";
import zh from "../../../../../../../../messages/zh.json";
import { PROPOSAL_DESIGN_CHANGED } from "@/components/design-links/api";
import { ProposalValidationChecklist } from "../proposal-validation-checklist";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(Object.entries({ en, zh }))("%s validation checklist", (locale, messages) => {
  it("renders the localized cycle path even when the issue has no field", async () => {
    const cycle = "Parser -> Tests -> Parser";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { valid: false, issues: [{
        id: "E-DEP-CYCLE",
        level: "error",
        message: `Task drafts form a dependency cycle: ${cycle}`,
        params: { cycle },
      }] } }),
    }));
    const onError = vi.fn();
    render(
      <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
        <ProposalValidationChecklist projectUuid="project" proposalUuid="proposal" status="draft" />
      </NextIntlClientProvider>,
    );

    await screen.findByText(locale === "en" ? "1 error" : "1 个错误");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText(messages.proposalValidation["E-DEP-CYCLE"].replace("{cycle}", cycle))).toBeTruthy();
    expect(onError).not.toHaveBeenCalled();
  });
});

type Issue = { id: string; level: "error" | "warning" | "info"; message: string; field?: string; params?: Record<string, string> };
const answer = (issues: Issue[]) => ({ ok: true, json: async () => ({ data: { valid: !issues.some((issue) => issue.level === "error"), issues } }) });
const mount = (locale: string, messages: typeof en) => {
  const onError = vi.fn();
  render(
    <NextIntlClientProvider locale={locale} messages={messages} onError={onError}>
      <ProposalValidationChecklist projectUuid="project" proposalUuid="proposal" status="draft" />
    </NextIntlClientProvider>,
  );
  return onError;
};

// What the design check sends: the idea or frame title in `field`, the rest in `params`.
const designIssues: Issue[] = [
  { id: "E-UI-MARK", level: "error", message: "m", field: "Export wizard" },
  { id: "E-DESIGN-MISSING", level: "error", message: "m", field: "Checkout flow", params: { ideas: "one", more: "0" } },
  { id: "E-DESIGN-MISSING", level: "error", message: "m", field: "Checkout flow", params: { ideas: "many", more: "2" } },
  { id: "E-DESIGN-MISSING", level: "error", message: "m", params: { ideas: "hidden", more: "0" } },
  { id: "E-DESIGN-CAPTURE", level: "error", message: "m", field: "Cart frame" },
  { id: "E-DESIGN-IDEA-DELETED", level: "error", message: "m" },
  { id: "I-DESIGN-WAIVED", level: "info", message: "m", params: { named: "yes", name: "Bill W" } },
  { id: "I-DESIGN-WAIVED", level: "info", message: "m", params: { named: "no", name: "" } },
];

describe.each(Object.entries({ en, zh, ja, ko }))("%s design rows", (locale, messages) => {
  it("shows each design message with its idea, frame or person, in the row style of its level", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(designIssues)));
    const onError = mount(locale, messages as typeof en);
    const t = createTranslator({ locale, messages: messages as typeof en, namespace: "proposalValidation" });
    await screen.findByText(t("errorCount", { count: 6 }));
    fireEvent.click(screen.getByRole("button"));

    const texts = designIssues.map((issue) => t(issue.id as "E-UI-MARK", { title: issue.field ?? "", ...issue.params }));
    expect(new Set(texts).size).toBe(texts.length);
    for (const [index, text] of texts.entries()) {
      const row = screen.getByText(text).parentElement!;
      const error = designIssues[index].level === "error";
      expect(row.className).toContain(error ? "bg-red-50 dark:bg-[#331619]" : "bg-blue-50 dark:bg-[#13253A]");
      expect(row.textContent).toContain(t(error ? "error" : "info"));
    }
    for (const index of [0, 1, 2]) expect(texts[index]).toContain(designIssues[index].field);
    expect(texts[2]).toContain("2");
    expect(texts[3]).not.toContain("Checkout flow");
    expect(texts[4]).toContain("Cart frame");
    expect(texts[6]).toContain("Bill W");
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("checking the design again", () => {
  const deleted: Issue = { id: "E-DESIGN-IDEA-DELETED", level: "error", message: "m" };
  const waived: Issue = { id: "I-DESIGN-WAIVED", level: "info", message: "m", params: { named: "yes", name: "Bill W" } };
  const text = en.proposalValidation;

  it("asks again after a design change and keeps the rows on screen while it waits", async () => {
    let release!: (value: unknown) => void;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(answer([deleted]))
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    mount("en", en);
    await screen.findByText("1 error");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText(text["E-DESIGN-IDEA-DELETED"])).toBeTruthy();

    act(() => { window.dispatchEvent(new Event(PROPOSAL_DESIGN_CHANGED)); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenLastCalledWith("/api/projects/project/proposals/proposal/validate");
    // Still the old answer, not the loading placeholder.
    expect(screen.getByText(text["E-DESIGN-IDEA-DELETED"])).toBeTruthy();
    expect(screen.getByText("1 error")).toBeTruthy();

    await act(async () => { release(answer([waived])); });
    await screen.findByText("Bill W said this proposal needs no design.");
    expect(screen.queryByText(text["E-DESIGN-IDEA-DELETED"])).toBeNull();
    expect(screen.getAllByText(text.passed).length).toBeGreaterThan(0);
  });

  it("stops listening when it leaves the page, and does not ask for a proposal that is no longer a draft", async () => {
    const fetchMock = vi.fn().mockResolvedValue(answer([deleted]));
    vi.stubGlobal("fetch", fetchMock);
    mount("en", en);
    await screen.findByText("1 error");
    cleanup();
    act(() => { window.dispatchEvent(new Event(PROPOSAL_DESIGN_CHANGED)); });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ProposalValidationChecklist projectUuid="project" proposalUuid="proposal" status="pending" />
      </NextIntlClientProvider>,
    );
    act(() => { window.dispatchEvent(new Event(PROPOSAL_DESIGN_CHANGED)); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
