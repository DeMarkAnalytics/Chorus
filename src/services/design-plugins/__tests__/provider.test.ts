import { describe, expect, it } from "vitest";
import { DesignProviderError, toDesignResult } from "../provider";

describe("toDesignResult", () => {
  it("wraps a value as ok", async () => {
    expect(await toDesignResult(async () => ({ editorUrl: "u" }))).toEqual({ ok: true, editorUrl: "u" });
  });

  it("maps a DesignProviderError to a failure without throwing", async () => {
    const r = await toDesignResult(async () => { throw new DesignProviderError("editor_not_open", "open it"); });
    expect(r).toEqual({ ok: false, code: "editor_not_open", message: "open it" });
  });

  it("maps an unknown error to upstream without leaking its message", async () => {
    const r = await toDesignResult(async () => { throw new Error("secret token abc in stack"); });
    expect(r).toEqual({ ok: false, code: "upstream", message: "Design provider failed" });
  });
});
