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

  it("keeps ok:true when the payload carries its own ok key", async () => {
    const r = await toDesignResult(async () => ({ ok: false as const, v: 1 }));
    expect(r).toEqual({ ok: true, v: 1 });
  });

  it.each(["AbortError", "TimeoutError"])("maps a %s from fetch to timeout", async (name) => {
    const r = await toDesignResult(async () => { throw Object.assign(new Error("aborted"), { name }); });
    expect(r).toEqual({ ok: false, code: "timeout", message: "Design provider timed out" });
  });

  it("maps an unknown error to upstream without leaking its message", async () => {
    const r = await toDesignResult(async () => { throw new Error("secret token abc in stack"); });
    expect(r).toEqual({ ok: false, code: "upstream", message: "Design provider failed" });
  });
});
