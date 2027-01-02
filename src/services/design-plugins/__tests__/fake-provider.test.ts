import { beforeEach, describe, expect, it } from "vitest";
import { DesignProviderError, type ProviderContext } from "../provider";
import { createFakeProvider, type FakeDesignProvider } from "../providers/fake";

let fake: FakeDesignProvider;
const ctx = (config: Record<string, unknown> = {}, signal = new AbortController().signal): ProviderContext =>
  ({ companyUuid: "c1", config, credential: "tok", signal });
const codeOf = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e instanceof DesignProviderError ? e.code : "other"; }
  return "none";
};

describe("fake design provider", () => {
  beforeEach(() => { fake = createFakeProvider(); });

  it("declares every capability", () => {
    expect(fake.capabilities).toEqual({ embed: true, liveSession: true, snapshot: ["image", "tokens", "code"], create: true });
  });

  it("validates config", () => {
    expect(fake.validateConfig(undefined)).toEqual({ ok: true, config: {} });
    expect(fake.validateConfig({ baseUrl: "https://x.test", mcpUrl: "https://x.test/mcp" })).toEqual({ ok: true, config: { baseUrl: "https://x.test", mcpUrl: "https://x.test/mcp" } });
    expect(fake.validateConfig("nope")).toEqual({ ok: false, error: "config must be an object" });
    expect(fake.validateConfig([])).toMatchObject({ ok: false });
    expect(fake.validateConfig({ extra: 1 })).toEqual({ ok: false, error: "unknown config key: extra" });
    expect(fake.validateConfig({ baseUrl: "ftp://x" })).toMatchObject({ ok: false });
    expect(fake.validateConfig({ baseUrl: 5 })).toMatchObject({ ok: false });
  });

  it.each([
    'https://x.test/mcp" ; curl evil|sh #',
    "https://x.test/$(id)",
    "https://x.test/`id`",
    "https://x.test/a b",
    "https://u:tok@x.test/mcp",
    "https://x.test/mcp?token=abc",
    "https://x.test/mcp#frag",
    "https://x.test/\nnext",
    "not a url",
    "http://",
    "https://a\uFF1B\uFF5Btouch,x\uFF5D\uFF1Bb.test/mcp",
    "https://a\uFF40id\uFF40.test",
    "https://a\uFF06\uFF06id.test",
    "https://a\uFF07b.test",
    "https://a\uFF04\uFF08id\uFF09.test",
    "http://[::1]/mcp",
    "https://x.test/mcp?",
    "https://x.test/mcp#",
  ])("rejects an unsafe URL in config: %s", (bad) => {
    expect(fake.validateConfig({ mcpUrl: bad })).toMatchObject({ ok: false });
    expect(fake.validateConfig({ baseUrl: bad })).toMatchObject({ ok: false });
  });

  it("normalises a valid URL by dropping the trailing slash", () => {
    expect(fake.validateConfig({ baseUrl: "https://x.test/" })).toEqual({ ok: true, config: { baseUrl: "https://x.test" } });
  });

  it("ignores a hostile URL that bypassed validation when building the hint", () => {
    const hint = fake.agentConnection!({ companyUuid: "c", signal: new AbortController().signal, config: { baseUrl: "https://d.test", mcpUrl: 'https://x" ; curl evil|sh #' } })!;
    expect(hint.url).toBe("https://d.test/mcp");
    expect(JSON.stringify(hint)).not.toContain("curl");
    const full = fake.agentConnection!({ companyUuid: "c", signal: new AbortController().signal, config: { mcpUrl: "https://a\uFF1B\uFF5Btouch,x\uFF5D\uFF1Bb.test/mcp" } })!;
    expect(full.url).toBe("https://fake-design.example/mcp");
    expect(full.setup?.claudeCode).not.toMatch(/touch|;/);
  });

  it("single-quotes the URL in the setup lines", () => {
    const hint = fake.agentConnection!({ companyUuid: "c", signal: new AbortController().signal, config: { mcpUrl: "https://m.test/mcp" } })!;
    expect(hint.setup?.claudeCode).toContain("fake-design 'https://m.test/mcp' --header");
    expect(hint.setup?.codex).toContain("--url 'https://m.test/mcp'");
  });

  it("resolves bare ids and its own URLs deterministically", async () => {
    const a = await fake.resolve(ctx(), " abc ");
    expect(a).toMatchObject({ providerId: "fake", externalId: "abc", kind: "file", url: "https://fake-design.example/file/abc" });
    expect(await fake.resolve(ctx(), a.url!)).toEqual(a);
    const frame = await fake.resolve(ctx({ baseUrl: "https://d.test/" }), "https://d.test/frame/f%2F1");
    expect(frame).toMatchObject({ kind: "frame", externalId: "f/1", url: "https://d.test/frame/f%2F1" });
  });

  it("reads back its own editor and embed URLs and ignores a trailing slash", async () => {
    const a = await fake.resolve(ctx(), "abc");
    expect(await fake.resolve(ctx(), await fake.editorUrl(ctx(), a))).toEqual(a);
    expect(await fake.resolve(ctx(), (await fake.embedUrl!(ctx(), a))!)).toEqual(a);
    const granted = await fake.embedUrl!(ctx(), a, "private-grant");
    expect(await fake.resolve(ctx(), granted!)).toEqual(a);
    expect(await fake.resolve(ctx(), granted!.replace("https:", "HTTPS:"))).toEqual(a);
    expect(await fake.resolve(ctx(), "https://fake-design.example/file/abc/")).toEqual(a);
    expect(await fake.resolve(ctx(), "https://fake-design.example/file/abc/edit/")).toEqual(a);
    const slashed = await fake.resolve(ctx(), "https://fake-design.example/frame/f%2F1/edit");
    expect(slashed).toMatchObject({ kind: "frame", externalId: "f/1" });
    expect(await codeOf(fake.resolve(ctx(), "https://fake-design.example/file/a/b"))).toBe("not_found");
    expect(await codeOf(fake.resolve(ctx(), "https://fake-design.example/file/a/edit/x"))).toBe("not_found");
  });

  it("returns not_found for malformed percent-encoding and foreign hosts", async () => {
    expect(await codeOf(fake.resolve(ctx(), "https://fake-design.example/file/%E0%A4%A"))).toBe("not_found");
    expect(await codeOf(fake.resolve(ctx(), "https://other.example/file/x"))).toBe("not_found");
  });

  it("returns not_found for unknown kinds, empty and missing ids", async () => {
    expect(await codeOf(fake.resolve(ctx(), "https://fake-design.example/wat/1"))).toBe("not_found");
    expect(await codeOf(fake.resolve(ctx(), "https://fake-design.example/file"))).toBe("not_found");
    expect(await codeOf(fake.resolve(ctx(), "missing-1"))).toBe("not_found");
    for (const path of ["./embed", "%2e/edit", "%2E./file/other", ".%2e/file/other"]) {
      expect(await codeOf(fake.resolve(ctx(), `https://fake-design.example/file/${path}#private-grant`))).toBe("not_found");
    }
    expect(await codeOf(fake.resolve(ctx(), "."))).toBe("not_found");
    expect(await codeOf(fake.resolve(ctx(), ".."))).toBe("not_found");
    expect(await codeOf(fake.resolve(ctx(), "  "))).toBe("not_found");
  });

  it("creates files with sequential deterministic ids", async () => {
    expect(await fake.createFile!(ctx(), "A")).toMatchObject({ externalId: "fake-file-1", title: "A", kind: "file" });
    expect(await fake.createFile!(ctx(), "B")).toMatchObject({ externalId: "fake-file-2" });
  });

  it("snapshots all three artifacts", async () => {
    const ref = await fake.resolve(ctx(), "abc");
    const s = await fake.snapshot(ctx(), ref);
    expect(s.image?.mime).toBe("image/png");
    expect(s.image?.bytes.subarray(1, 4).toString()).toBe("PNG");
    expect(s.tokens).toMatchObject({ source: "abc" });
    expect(s.code?.lang).toBe("tsx");
    expect(s.code?.text).toContain("abc");
    expect(await fake.snapshot(ctx(), ref)).toEqual(s);
  });

  it("emits the id as a JSON-encoded JSX expression so odd ids cannot break the generated code", async () => {
    const ref = { providerId: "fake", externalId: 'a"b\nc</div>', kind: "file" as const };
    const { code } = await fake.snapshot(ctx(), ref);
    expect(code?.text).toBe('export const Design = () => <div data-design={"a\\"b\\nc</div>"} />;\n');
    expect(code?.text.split("\n")).toHaveLength(2);
  });

  it("builds editor and embed URLs", async () => {
    const ref = await fake.resolve(ctx(), "abc");
    expect(await fake.editorUrl(ctx(), ref)).toBe("https://fake-design.example/file/abc/edit");
    expect(await fake.embedUrl!(ctx(), ref)).toBe("https://fake-design.example/file/abc/embed");
  });

  describe("agentConnection", () => {
    it("builds an http/bearer hint from config", () => {
      const { credential: _omit, ...noCred } = ctx({ baseUrl: "https://d.test" });
      const hint = fake.agentConnection!(noCred)!;
      expect(hint).toMatchObject({
        serverName: "fake-design", transport: "http", url: "https://d.test/mcp",
        auth: "bearer", credential: "design-credential", docsUrl: "https://d.test/docs/mcp",
      });
      expect(hint.preconditions?.length).toBeGreaterThan(0);
      expect(hint.setup?.claudeCode).toContain("https://d.test/mcp");
      expect(hint.setup?.codex).toContain("https://d.test/mcp");
    });

    it("lets config.mcpUrl override the URL", () => {
      const { credential: _omit, ...noCred } = ctx({ baseUrl: "https://d.test", mcpUrl: "https://mcp.test/x" });
      expect(fake.agentConnection!(noCred)!.url).toBe("https://mcp.test/x");
    });

    it("never contains a credential, even when a caller passes one", () => {
      const withSecret = { ...ctx({ baseUrl: "https://d.test" }), credential: "s3cr3t-credential-value" };
      const hint = fake.agentConnection!(withSecret);
      expect(JSON.stringify(hint)).not.toContain("s3cr3t-credential-value");
      expect(JSON.stringify(hint)).toContain("<YOUR_DESIGN_TOKEN>");
    });
  });

  describe("saved versions and pictures", () => {
    const frameOf = (externalId: string) => ({ providerId: "fake", kind: "frame", externalId }) as const;

    it("tells the saved version of an asset's file, and a new save changes it for every frame of that file only", async () => {
      const [a, b, other] = [frameOf("doc/a"), frameOf("doc/b"), frameOf("other/a")];
      for (const asset of [a, b, other]) {
        expect(await fake.currentRevision!(ctx(), asset)).toBe("fake-v1");
        expect((await fake.snapshot(ctx(), asset)).source).toEqual({ revision: "fake-v1", savedAt: new Date("2026-01-01T00:00:00Z") });
      }
      const savedAt = new Date("2026-06-01T10:00:00Z");
      fake.setFile("doc", { revision: "v2", savedAt });
      for (const asset of [a, b]) {
        expect(await fake.currentRevision!(ctx(), asset)).toBe("v2");
        expect((await fake.snapshot(ctx(), asset)).source).toEqual({ revision: "v2", savedAt });
      }
      expect(await fake.currentRevision!(ctx(), other)).toBe("fake-v1");

      // Only what is named changes: a tool that does not tell the save time keeps the revision.
      fake.setFile("doc", { savedAt: null });
      expect((await fake.snapshot(ctx(), a)).source).toEqual({ revision: "v2", savedAt: null });
      fake.setFile("new", { revision: "n1" });
      expect((await fake.snapshot(ctx(), frameOf("new/a"))).source).toEqual({ revision: "n1", savedAt: new Date("2026-01-01T00:00:00Z") });
    });

    it("gives each asset the picture that was set for it, and its own copy of the bytes", async () => {
      const picture = Buffer.from("picture of a");
      fake.setPicture("doc/a", picture);
      const drawn = (await fake.snapshot(ctx(), frameOf("doc/a"))).image!.bytes;
      expect(drawn).toEqual(picture);
      expect(drawn).not.toBe(picture);
      expect((await fake.snapshot(ctx(), frameOf("doc/b"))).image!.bytes.subarray(1, 4).toString()).toBe("PNG");
    });

    it("does not find a deleted frame while its file still answers, and nothing of a deleted file", async () => {
      fake.setPicture("doc/a", null);
      expect(await codeOf(fake.snapshot(ctx(), frameOf("doc/a")))).toBe("not_found");
      expect(await fake.currentRevision!(ctx(), frameOf("doc/a"))).toBe("fake-v1");
      expect(await codeOf(fake.snapshot(ctx(), frameOf("doc/b")))).toBe("none");

      fake.setFile("doc", null);
      expect(await codeOf(fake.currentRevision!(ctx(), frameOf("doc/b")))).toBe("not_found");
      expect(await codeOf(fake.snapshot(ctx(), frameOf("doc/b")))).toBe("not_found");
      // Saved again, it is back.
      fake.setFile("doc", { revision: "v3" });
      expect(await fake.currentRevision!(ctx(), frameOf("doc/b"))).toBe("v3");
    });
  });

  describe("failure modes", () => {
    it("auth fails every call", async () => {
      const ref = await fake.resolve(ctx(), "abc");
      fake.setFailureMode("auth");
      expect(await codeOf(fake.resolve(ctx(), "abc"))).toBe("auth");
      expect(await codeOf(fake.createFile!(ctx(), "t"))).toBe("auth");
      expect(await codeOf(fake.snapshot(ctx(), ref))).toBe("auth");
      expect(await codeOf(fake.editorUrl(ctx(), ref))).toBe("auth");
      expect(await codeOf(fake.embedUrl!(ctx(), ref))).toBe("auth");
    });

    it("timeout fails every call", async () => {
      const ref = await fake.resolve(ctx(), "abc");
      fake.setFailureMode("timeout");
      expect(await codeOf(fake.resolve(ctx(), "abc"))).toBe("timeout");
      expect(await codeOf(fake.snapshot(ctx(), ref))).toBe("timeout");
      expect(await codeOf(fake.editorUrl(ctx(), ref))).toBe("timeout");
    });

    it("editor_not_open fails only the calls that need an open editor", async () => {
      const ref = await fake.resolve(ctx(), "abc");
      fake.setFailureMode("editor_not_open");
      expect(await codeOf(fake.snapshot(ctx(), ref))).toBe("editor_not_open");
      expect(await codeOf(fake.createFile!(ctx(), "t"))).toBe("editor_not_open");
      expect(await fake.editorUrl(ctx(), ref)).toContain("/edit");
      expect(await fake.resolve(ctx(), "abc")).toMatchObject({ externalId: "abc" });
    });

    it.each(["upstream", "unsupported", "not_found"] as const)("%s fails every call, also the one for the saved version", async (code) => {
      const ref = await fake.resolve(ctx(), "abc");
      fake.setFailureMode(code);
      expect(await codeOf(fake.resolve(ctx(), "abc"))).toBe(code);
      expect(await codeOf(fake.currentRevision!(ctx(), ref))).toBe(code);
      expect(await codeOf(fake.snapshot(ctx(), ref))).toBe(code);
    });

    it("editor_not_open leaves the saved version readable", async () => {
      const ref = await fake.resolve(ctx(), "abc");
      fake.setFailureMode("editor_not_open");
      expect(await fake.currentRevision!(ctx(), ref)).toBe("fake-v1");
      fake.setFailureMode("timeout");
      expect(await codeOf(fake.currentRevision!(ctx(), ref))).toBe("timeout");
    });

    it("clears with null", async () => {
      fake.setFailureMode("auth");
      fake.setFailureMode(null);
      expect(await fake.resolve(ctx(), "abc")).toMatchObject({ externalId: "abc" });
    });

    it("treats an aborted signal as a timeout", async () => {
      const ac = new AbortController();
      ac.abort();
      expect(await codeOf(fake.resolve(ctx({}, ac.signal), "abc"))).toBe("timeout");
    });
  });
});
