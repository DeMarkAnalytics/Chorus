import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenPencilProvider } from "../providers/openpencil";
import { type ProviderContext, toDesignResult } from "../provider";
import { getDesignProvider, resetDesignProvidersForTests } from "../registry";
// Cloud v0.18.0 responses from a disposable server. Both copies of the secret are synthetic.
import records from "./openpencil-0.18.0.json";

const provider = createOpenPencilProvider();
const baseUrl = "https://pencil.example:8640/cloud";
const { id, workspaceId, name } = records.saved.body.document;
const config = { baseUrl, workspaceId };
const editor = baseUrl + "/documents/" + id;
const ctx: ProviderContext = {
  config, companyUuid: "company", signal: new AbortController().signal, credential: "private-token", credentialScope: "write",
};
const file = { providerId: "openpencil", kind: "file", externalId: id } as const;
const frame = { ...file, kind: "frame", externalId: id + "/12:3" } as const;
const fetchMock = vi.fn<typeof fetch>();
function answer({ status, body }: { status: number; body: unknown }) {
  fetchMock.mockResolvedValueOnce(Response.json(body, { status }));
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  (globalThis as { chorusOpenPencilNames?: Map<string, unknown> }).chorusOpenPencilNames?.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetDesignProvidersForTests();
});

describe("OpenPencil Cloud 0.18.0", () => {
  it("registers only on opt-in and advertises snapshots and frame listing", () => {
    resetDesignProvidersForTests();
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", undefined);
    expect(getDesignProvider("openpencil")).toBeUndefined();
    resetDesignProvidersForTests();
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    expect(getDesignProvider("openpencil")).toMatchObject({ displayName: "OpenPencil", capabilities: { snapshot: ["image", "tokens", "code"], create: true, liveSession: true, embed: true } });
    expect(provider.listAssets).toBeTypeOf("function");
  });

  it.each([null, [], {}, { workspaceId }, { baseUrl }, { ...config, workspaceId: "bad" },
    { ...config, token: ctx.credential }, { ...config, mcpUrl: "file:///tmp/file" },
    ...["https://user@a.test", "https://a.test?query", "https://a.test/#secret", "javascript:alert(1)", "https://a.test；"].map(baseUrl => ({ baseUrl, workspaceId })),
  ])("rejects malformed or unsafe settings %#", (input) => {
    const result = provider.validateConfig(input);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(ctx.credential);
  });

  it("enforces the deployment's optional Cloud address restriction on config and use", async () => {
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_BASE_URL", baseUrl + "/");
    expect(provider.validateConfig(config).ok).toBe(true);
    const other = { ...config, baseUrl: baseUrl + "/elsewhere" };
    expect(provider.validateConfig(other).ok).toBe(false);
    await expect(provider.resolve({ ...ctx, config: other }, id)).rejects.toMatchObject({ code: "unsupported" });
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_BASE_URL", "invalid");
    expect(provider.validateConfig(config).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalizes origins and provides a secret-free connection with an optional override", () => {
    expect(provider.validateConfig({ ...config, baseUrl: baseUrl + "/" })).toEqual({ ok: true, config });
    const hint = provider.agentConnection!(ctx);
    expect(hint).toMatchObject({ serverName: "openpencil", auth: "bearer", url: baseUrl + "/mcp", transport: "http" });
    expect(hint?.preconditions?.[0]).toContain("chorus design-tab start");
    expect(hint?.preconditions?.[0]).toContain("--password-file");
    expect(JSON.stringify(hint)).not.toContain(ctx.credential);
    const mcpUrl = "https://mcp.example/pencil";
    expect(provider.agentConnection!({ ...ctx, config: { ...config, mcpUrl } })?.url).toBe(mcpUrl);
    expect(provider.agentConnection!({ ...ctx, config: {} })).toBeNull();
  });

  it.each([id, editor, id + "#node=12:3", editor + "#node=12:3", frame.externalId])("resolves %s from the configured server", async input => {
    answer(records.saved);
    const ref = await provider.resolve(ctx, input);
    expect(ref).toMatchObject(input.endsWith("12:3") ? frame : file);
    expect(await provider.editorUrl(ctx, ref)).toBe(editor);
    expect(fetchMock).toHaveBeenCalledWith(baseUrl + "/api/documents/" + id + "/summary", expect.objectContaining({
      headers: { Authorization: "Bearer " + ctx.credential }, signal: ctx.signal, redirect: "error", cache: "no-store",
    }));
  });

  it("tells the saved version of a file and of its frames with one small request, and none for a document never saved", async () => {
    for (const ref of [file, frame]) {
      answer(records.saved);
      expect(await provider.currentRevision!(ctx, ref)).toBe(records.saved.body.document.currentRevisionId);
    }
    answer(records.unsaved);
    expect(await provider.currentRevision!(ctx, file)).toBeNull();
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual(Array(3).fill([baseUrl + "/api/documents/" + id + "/summary", "GET"]));

    // A document that is gone or that the token may not read is the tool's own answer, not an outage.
    answer(records.missing);
    expect(await toDesignResult(async () => ({ revision: await provider.currentRevision!(ctx, file) }))).toMatchObject({ ok: false, code: "not_found" });
    answer(records.unauthorized);
    expect(await toDesignResult(async () => ({ revision: await provider.currentRevision!(ctx, file) }))).toMatchObject({ ok: false, code: "auth" });
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await toDesignResult(async () => ({ revision: await provider.currentRevision!(ctx, file) }))).toMatchObject({ ok: false, code: "upstream" });
  });

  it.each([editor.replace("pencil.", "other."), editor.replace("8640", "8641"), editor.replace("/cloud", ""),
    editor.replace("//", "//someone@"), editor + "/../" + id, editor + "/%2e%2e/" + id, editor + "?x", editor + "#node=", id + "#node=../x", "bad", "https://%"])(
    "rejects invalid input or foreign addresses before sending a credential %#", async input => {
      await expect(provider.resolve(ctx, input)).rejects.toMatchObject({ code: "not_found" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

  it("refuses to reopen or share a stored address after a server change, even with the same document ID", async () => {
    const moved = { ...ctx, config: { ...config, baseUrl: baseUrl + "/other" } };
    const old = { ...file, url: editor };
    await expect(provider.editorUrl(moved, old)).rejects.toMatchObject({ code: "not_found" });
    await expect(provider.openEmbed!(moved, old)).rejects.toMatchObject({ code: "not_found" });
    await expect(provider.embedUrl!(moved, old, records.share.body.share.id + "#" + records.share.body.secret)).rejects.toMatchObject({ code: "not_found" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a share confirmed editable during renewal as a lost view grant", async () => {
    const { share, secret } = records.share.body;
    answer({ status: 200, body: { share: { ...share, permission: "edit" } } });
    await expect(provider.renewEmbed!(ctx, file, share.id + "#" + secret)).rejects.toMatchObject({ code: "not_found" });
  });

  it("rejects oversized replies before reading an upstream JSON body", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(records.saved.body, { headers: { "Content-Length": "50000000" } }));
    await expect(provider.resolve(ctx, id)).rejects.toMatchObject({ code: "upstream" });
  });

  it("bounds decoded data even without a content length", async () => {
    fetchMock.mockResolvedValueOnce(new Response(" ".repeat(1024 * 1024) + JSON.stringify(records.saved.body)));
    await expect(provider.resolve(ctx, id)).rejects.toMatchObject({ code: "upstream" });
  });

  it("creates in the selected workspace and links an unsaved file without creating a share", async () => {
    answer(records.create);
    const created = await provider.createFile!(ctx, name);
    expect(created).toMatchObject({ kind: "file", externalId: id, title: name, url: editor });
    expect(fetchMock).toHaveBeenCalledWith(baseUrl + "/api/workspaces/" + workspaceId + "/documents",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ name }) }));
    answer(records.unsaved);
    expect(await provider.resolve(ctx, editor)).toEqual(created);
    answer(records.unsaved);
    expect(await provider.openEmbed!(ctx, created)).toBeNull();
    answer(records.unsaved);
    await expect(provider.resolve(ctx, id + "#node=12:3")).rejects.toMatchObject({ code: "not_found", message: "This document has no saved version yet" });
    expect(fetchMock.mock.calls.slice(1).map(([, init]) => init?.method)).toEqual(["GET", "GET", "GET"]);
  });

  it("creates a view-only share, renews the same grant and expires it without revoking", async () => {
    const days90 = 90 * 86400000;
    const path = baseUrl + "/api/documents/" + id + "/shares";
    const { share, secret } = records.share.body;
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(share.expiresAt) - days90);
    answer(records.saved);
    answer(records.share);
    const opened = await provider.openEmbed!(ctx, file);
    expect(opened?.expiresAt.getTime()).toBe(Date.now() + days90);
    const grant = opened!.grant;
    expect(await provider.embedUrl!(ctx, file, grant)).toBe(baseUrl + "/embed/share/" + share.id + "#" + secret);
    expect(await provider.embedUrl!(ctx, file)).toBeNull();
    expect(await provider.embedUrl!(ctx, frame, grant)).toBeNull();
    expect(await provider.openEmbed!(ctx, frame)).toBeNull();
    vi.setSystemTime(Date.parse(records.renew.body.share.expiresAt) - days90);
    answer(records.renew);
    expect((await provider.renewEmbed!(ctx, file, grant)).expiresAt.getTime()).toBe(Date.now() + days90);
    vi.setSystemTime(Date.parse(records.close.body.share.expiresAt));
    answer(records.close);
    await provider.closeEmbed!(ctx, file, grant);
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method, init?.body && JSON.parse(String(init.body))])).toEqual([
      [baseUrl + "/api/documents/" + id + "/summary", "GET", undefined],
      [path, "POST", { permission: "view", expiresAt: share.expiresAt }],
      [path + "/" + share.id, "PATCH", { permission: "view", expiresAt: records.renew.body.share.expiresAt }],
      [path + "/" + share.id, "PATCH", { expiresAt: records.close.body.share.expiresAt }],
    ]);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it.each([
    [records.unauthorized, "auth"], [records.forbidden, "auth"], [records.missing, "not_found"],
    [records.badRequest, "upstream"], [records.conflict, "upstream"],
    // The specified legacy 409 mapping is defensive. 0.18.0 tool calls return a 200 failure outcome.
    [{ status: 409, body: { error: { code: "editor_not_open" } } }, "editor_not_open"],
    [{ status: 500, body: {} }, "upstream"], [{ status: 200, body: {} }, "upstream"],
  ] as const)("maps response %# without reflecting upstream content", async (record, code) => {
    answer({ ...record, body: { ...record.body, message: "raw-upstream " + ctx.credential } });
    const result = await toDesignResult(() => provider.resolve(ctx, id));
    expect(result).toMatchObject({ ok: false, code });
    expect(JSON.stringify(result)).not.toMatch(/raw-upstream|private-token/);
  });

  it.each([[401, "auth"], [403, "auth"], [404, "not_found"], [400, "upstream"], [500, "upstream"]] as const)(
    "cancels the unused HTTP %s body without losing the status mapping", async (status, code) => {
      const cancel = vi.fn().mockRejectedValue(new Error("raw-upstream"));
      fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status }));
      const result = await toDesignResult(() => provider.resolve(ctx, id));
      expect(cancel).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ ok: false, code });
      expect(JSON.stringify(result)).not.toContain("raw-upstream");
    },
  );

  it("does not leak network errors or grant data, or send requests without access", async () => {
    fetchMock.mockRejectedValueOnce(new Error("private-token"));
    await expect(provider.resolve(ctx, id)).rejects.toMatchObject({ code: "upstream", message: "OpenPencil could not complete the request" });
    await expect(provider.resolve({ ...ctx, credential: undefined }, id)).rejects.toMatchObject({ code: "auth" });
    await expect(provider.createFile!({ ...ctx, credentialScope: "read" }, name)).rejects.toMatchObject({ code: "auth" });
    await expect(provider.closeEmbed!(ctx, file, "../bad#secret")).rejects.toMatchObject({ code: "not_found" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// The provider's snapshot and frame-list code, run against a stand-in renderer process that records
// each request and answers in the real renderer's format.
describe("OpenPencil snapshots and frame lists", () => {
  const revisionId = "90b4cc19-099b-4cc9-881f-ff277f953426";
  const savedAt = "2026-12-23T00:11:56.000Z";
  const source = { revision: revisionId, savedAt: new Date(savedAt) };
  const tokens = { "applied.tokens.json": { color: { $value: "#2255CC" } } };
  let temp: string;
  const requests = async () => JSON.parse(await readFile(join(temp, "requests.json"), "utf8"));

  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), "openpencil-provider-test-"));
    const script = join(temp, "renderer.mjs");
    await writeFile(script, `
      import { stdin, stdout } from "node:process";
      import { readFile, writeFile } from "node:fs/promises";
      import { join } from "node:path";
      const chunks = [];
      for await (const chunk of stdin) chunks.push(chunk);
      const { outDir, ...input } = JSON.parse(Buffer.concat(chunks).toString());
      const log = ${JSON.stringify(join(temp, "requests.json"))};
      const seen = JSON.parse(await readFile(log, "utf8").catch(() => "[]"));
      await writeFile(log, JSON.stringify([...seen, input]));
      const source = { revisionId: ${JSON.stringify(revisionId)}, savedAt: ${JSON.stringify(savedAt)} };
      async function draw({ nodeId, want }, index) {
        if (nodeId === "99:99") return { ok: false, code: "frame_not_found" };
        const files = {};
        if (want.includes("image")) await writeFile(join(outDir, files.image = index + ".png"), "image of " + (nodeId ?? "page"));
        if (want.includes("code")) await writeFile(join(outDir, files.code = index + ".jsx"), "<div data-name=\\"" + nodeId + "\\" />");
        if (want.includes("tokens")) await writeFile(join(outDir, files.tokens = "tokens.json"), ${JSON.stringify(JSON.stringify(tokens))});
        return { ok: true, files, warnings: [], ...(nodeId && { title: "Name of " + nodeId }) };
      }
      if (input.want === "assets") {
        const assets = [{ nodeId: "12:3", title: "Home" }, { nodeId: "12:9", title: "12:9" }];
        if (input.nodeId === "40:1") assets.push({ nodeId: "40:1", title: "Nested row" });
        if (input.nodeId === "66:6") process.exit(1);
        stdout.write(JSON.stringify({ ok: true, revisionId: source.revisionId, assets }));
      } else if (input.targets) {
        stdout.write(JSON.stringify({ ok: true, ...source, results: await Promise.all(input.targets.map(draw)) }));
      } else {
        stdout.write(JSON.stringify({ ...await draw(input, 0), ...source }));
      }
    `);
    vi.stubEnv("OPENPENCIL_RENDER_PATH", script);
  });
  afterEach(() => rm(temp, { recursive: true, force: true }));

  const document = { baseUrl, token: ctx.credential, documentId: id };

  it("snapshots a whole file as its first page's image and the tokens, without code", async () => {
    expect(await provider.snapshot(ctx, file)).toEqual({
      source, image: { mime: "image/png", bytes: Buffer.from("image of page") }, tokens,
    });
    expect(await requests()).toEqual([{ ...document, want: ["image", "tokens"] }]);
  });

  it("links a frame or component address and snapshots it with image, tokens and code", async () => {
    answer(records.saved);
    const linked = await provider.resolve(ctx, editor + "#node=12:3");
    expect(linked.title).toBe("Home");
    expect(await provider.snapshot(ctx, linked)).toEqual({
      source, title: "Name of 12:3", image: { mime: "image/png", bytes: Buffer.from("image of 12:3") }, tokens,
      code: { lang: "jsx", text: '<div data-name="12:3" />' },
    });
    expect(await requests()).toEqual([
      { ...document, nodeId: "12:3", want: "assets" },
      { ...document, nodeId: "12:3", want: ["image", "tokens", "code"] },
    ]);
  });

  // The summary's revision has to match the one the renderer read for a stored name to be used.
  const savedSummary = { ...records.saved, body: { document: { ...records.saved.body.document, currentRevisionId: revisionId } } };
  const titleOf = async (node: string) => {
    answer(savedSummary);
    return (await provider.resolve(ctx, id + "/" + node)).title;
  };

  it("names frames from the frame list without reading the document again", async () => {
    await provider.listAssets!(ctx, file);
    expect(await titleOf("12:3")).toBe("Home");
    expect(await requests()).toEqual([{ ...document, want: "assets" }]);
  });

  it("asks for a nested frame or component by its layer ID, once per revision", async () => {
    await provider.listAssets!(ctx, file);
    expect(await titleOf("40:1")).toBe("Nested row");
    expect(await titleOf("40:1")).toBe("Nested row");
    expect(await titleOf("12:3")).toBe("Home");
    expect(await requests()).toEqual([{ ...document, want: "assets" }, { ...document, nodeId: "40:1", want: "assets" }]);

    // A later revision can have renamed it.
    answer({ ...savedSummary, body: { document: { ...savedSummary.body.document, currentRevisionId: workspaceId } } });
    await provider.resolve(ctx, id + "/40:1");
    expect(await requests()).toHaveLength(3);
  });

  it("falls back to the document and layer ID when the frame has no name, is missing or can't be read", async () => {
    for (const node of ["12:9", "77:7", "66:6"]) expect(await titleOf(node)).toBe(name + " · " + node);
    vi.stubEnv("OPENPENCIL_RENDER_PATH", undefined);
    expect(await titleOf("88:8")).toBe(name + " · 88:8");
  });

  it("links under the fallback name when the renderer takes longer than 15 seconds", async () => {
    const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new DOMException("late", "TimeoutError")));
    try {
      expect(await titleOf("12:3")).toBe(name + " · 12:3");
      expect(limit).toHaveBeenCalledWith(15_000);
    } finally {
      limit.mockRestore();
    }
  });

  it("counts the time the document summary takes towards those 15 seconds", async () => {
    const started: AbortController[] = [];
    const limit = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      started.push(new AbortController());
      return started.at(-1)!.signal;
    });
    // The summary answers after every limit that was already running has passed.
    fetchMock.mockImplementationOnce(async () => {
      for (const controller of started) controller.abort(new DOMException("late", "TimeoutError"));
      return Response.json(savedSummary.body);
    });
    try {
      expect((await provider.resolve(ctx, id + "/12:3")).title).toBe(name + " · 12:3");
    } finally {
      limit.mockRestore();
    }
  });

  it("does not use a stored name for a caller who can't read the document", async () => {
    await provider.listAssets!(ctx, file);
    answer({ status: 403, body: {} });
    await expect(provider.resolve(ctx, frame.externalId)).rejects.toMatchObject({ code: "auth" });
  });

  it("refuses to snapshot without a token or from another server, before starting the renderer", async () => {
    await expect(provider.snapshot({ ...ctx, credential: undefined }, file)).rejects.toMatchObject({ code: "auth" });
    await expect(provider.snapshot(ctx, { ...frame, url: editor.replace("pencil.", "other.") + "#node=12:3" })).rejects.toMatchObject({ code: "not_found" });
    await expect(provider.snapshot(ctx, { ...frame, externalId: id + "/bad" })).rejects.toMatchObject({ code: "not_found" });
    await expect(requests()).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("pins a file and its frames from one renderer run and keeps a missing frame's own failure", async () => {
    const batch = provider.snapshotBatch!;
    const missing = { ...frame, externalId: id + "/99:99" };
    const other = { ...file, externalId: workspaceId };
    expect(batch.groupKey(file)).toBe(batch.groupKey(frame));
    expect(batch.groupKey({ ...frame, url: editor + "#node=12:3" })).toBe(batch.groupKey({ ...file, url: editor }));
    expect(batch.groupKey(other)).not.toBe(batch.groupKey(file));
    expect(batch.groupKey({ ...file, url: editor.replace("pencil.", "other.") })).not.toBe(batch.groupKey({ ...file, url: editor }));

    const capture = await batch.capture(ctx, [file, frame, missing]);
    try {
      expect(await capture.read(0)).toEqual({
        ok: true, artifacts: { source, image: { mime: "image/png", bytes: Buffer.from("image of page") }, tokens },
      });
      expect(await capture.read(1)).toEqual({
        ok: true, artifacts: {
          source, title: "Name of 12:3", image: { mime: "image/png", bytes: Buffer.from("image of 12:3") }, tokens,
          code: { lang: "jsx", text: '<div data-name="12:3" />' },
        },
      });
      expect(await capture.read(2)).toEqual({ ok: false, code: "not_found", message: "OpenPencil frame not found in the saved document" });
    } finally {
      await capture.dispose();
    }
    expect(await requests()).toEqual([{
      ...document, want: ["image", "tokens", "code"],
      targets: [
        { want: ["image", "tokens"] },
        { nodeId: "12:3", want: ["image", "tokens", "code"] },
        { nodeId: "99:99", want: ["image", "tokens", "code"] },
      ],
    }]);
    await expect(batch.capture(ctx, [file, other])).rejects.toMatchObject({ code: "not_found" });
    expect(await requests()).toHaveLength(1);
  });

  it("lists a file's frames as linkable frame addresses", async () => {
    expect(await provider.listAssets!(ctx, file)).toEqual([
      { providerId: "openpencil", kind: "frame", externalId: id + "/12:3", url: editor + "#node=12:3", title: "Home" },
      { providerId: "openpencil", kind: "frame", externalId: id + "/12:9", url: editor + "#node=12:9", title: "12:9" },
    ]);
    expect(await requests()).toEqual([{ ...document, want: "assets" }]);
    await expect(provider.listAssets!(ctx, frame)).rejects.toMatchObject({ code: "not_found" });
    await expect(provider.listAssets!({ ...ctx, credential: undefined }, file)).rejects.toMatchObject({ code: "auth" });
    expect(await requests()).toHaveLength(1);
  });
});
