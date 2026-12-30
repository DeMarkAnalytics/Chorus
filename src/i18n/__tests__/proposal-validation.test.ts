import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";
import ko from "../../../messages/ko.json";
import ja from "../../../messages/ja.json";

describe.each(Object.entries({ en, zh, ko, ja }))("%s proposal validation messages", (locale, messages) => {
  it("renders dependency and kind issues with their context", () => {
    const errors: Error[] = [];
    const t = createTranslator({ locale, messages, namespace: "proposalValidation", onError: (error) => errors.push(error) });
    const issues = [
      { id: "E-DEP-UNKNOWN", values: { title: "Parser" } },
      { id: "E-DEP-SELF", values: { title: "Parser" } },
      { id: "E-DEP-CYCLE", values: { cycle: "Parser -> Tests -> Parser" } },
      { id: "E-SET-COUNT", values: {} },
      { id: "E-SET-REASON", values: { title: "Export", position: "2" } },
      { id: "E-SET-EMPTY", values: { title: "Export", position: "2" } },
      { id: "E-SET-TASK", values: { title: "Parser", problem: "none", position: "" }, shown: ["Parser"] },
      { id: "E-SET-TASK", values: { title: "Parser", problem: "several", position: "" }, shown: ["Parser"] },
      { id: "E-SET-TASK", values: { title: "Export", problem: "unknown", position: "2" }, shown: ["Export", "2"] },
      { id: "E-SET-ORDER", values: { title: "Parser", position: "1", other: "Tests", otherPosition: "2" } },
      { id: "E-SET-OTHER", values: {} },
      { id: "W-SET-NO-DEP", values: {} },
      { id: "W-SET-OFF", values: {} },
      { id: "W-IMPL", values: {} },
      { id: "I-KIND", values: {} },
      { id: "I-REPOSITORIES", values: {} },
      { id: "E-UI-MARK", values: { title: "Export button" } },
      { id: "E-DESIGN-MISSING", values: { ideas: "one", more: "0", title: "Export button" }, shown: ["Export button"] },
      { id: "E-DESIGN-MISSING", values: { ideas: "many", more: "2", title: "Export button" }, shown: ["Export button", "2"] },
      { id: "E-DESIGN-CAPTURE", values: { title: "Checkout frame" } },
      { id: "E-DESIGN-IDEA-DELETED", values: {} },
      { id: "I-DESIGN-WAIVED", values: { named: "yes", name: "Ada Lovelace" }, shown: ["Ada Lovelace"] },
    ] as const;
    for (const issue of issues) {
      const text = t(issue.id, issue.values);
      expect(text).not.toContain(`proposalValidation.${issue.id}`);
      // Every value appears in the text, except the selectors that only choose its wording.
      for (const value of "shown" in issue ? issue.shown : Object.values(issue.values ?? {})) expect(text).toContain(value);
    }
    expect(errors).toEqual([]);
  });

  it("names no idea and no person when the server gives none", () => {
    const errors: Error[] = [];
    const t = createTranslator({ locale, messages, namespace: "proposalValidation", onError: (error) => errors.push(error) });
    // An approver who cannot see every input idea, and a waiver whose author no longer has a name.
    const hidden = t("E-DESIGN-MISSING", { ideas: "hidden", more: "0", title: "" });
    const unnamed = t("I-DESIGN-WAIVED", { named: "no", name: "" });
    for (const text of [hidden, unnamed]) {
      expect(text).not.toContain("proposalValidation.");
      expect(text).not.toMatch(/[“"「]\s*[”"」]/);
    }
    expect(hidden).not.toBe(t("E-DESIGN-MISSING", { ideas: "one", more: "0", title: "Export button" }));
    expect(errors).toEqual([]);
  });
});
