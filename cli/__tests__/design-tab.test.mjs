import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chromePath, privateDir } from "../design-tab/browser.mjs";
import { exportFile, layerName, layers } from "../design-tab/layers.mjs";
import { host, lease } from "../design-tab/host.mjs";
import { difference, documentURL, observeUploads, openPencil, readPassword, verifySave } from "../design-tab/openpencil.mjs";

const dirs = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "design-tab-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const url = "https://design.test/documents/80000000-1111-4222-8333-444444444444";

describe("design tab arguments", () => {
  it("takes the IDs OpenPencil gives layers, inside instances too", () => {
    const save = id => spawnSync(process.execPath,
      [fileURLToPath(new URL("../../chorus.mjs", import.meta.url)), "design-tab", "save", "--url", url, "--expect", id],
      { env: { ...process.env, HOME: temp() }, encoding: "utf8" }).stderr;
    for (const id of ["12:34", "I16:25;16:19", "I16:25;16:23;16:19"]) expect(save(id)).not.toMatch(/Use --expect/);
    for (const id of ["12", "I16:25", "16:25;16:19", "I16:25;x"]) expect(save(id)).toMatch(/Use --expect/);
  });
});

describe("design tab credentials", () => {
  it("fails clearly before opening files without POSIX ownership support", () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, "getuid");
    const path = join(temp(), "absent");
    try {
      Object.defineProperty(process, "getuid", { value: undefined, configurable: true });
      expect(() => privateDir(path)).toThrow(/Linux devbox/);
      expect(() => readPassword(path)).toThrow(/Linux devbox/);
    } finally {
      if (descriptor) Object.defineProperty(process, "getuid", descriptor);
      else delete process.getuid;
    }
  });
  it("reports a missing system browser", () => {
    expect(() => chromePath(join(temp(), "missing"))).toThrow(/Chrome not found/);
  });
  it("requires HTTPS off loopback and a plain document URL", () => {
    expect(documentURL(url)).toBe(url);
    for (const suffix of ["#", "?", "?#"]) expect(documentURL(url + suffix)).toBe(url);
    expect(documentURL(url.replace("https://design.test", "http://localhost:8000"))).toContain("localhost");
    for (const value of [url.replace("https:", "http:"), url + "#secret", url + "?token=secret",
      url.replace("design", "user:secret@design"), "bad"]) {
      expect(() => documentURL(value)).toThrow(/^Use --url/);
    }
  });
  it("checks the actual open file and refuses links and readable files", () => {
    const dir = temp(), file = join(dir, "private");
    writeFileSync(file, "  keep spaces  \n", { mode: 0o600 });
    expect(readPassword(file)).toBe("  keep spaces  ");
    symlinkSync(file, file + "-link");
    expect(() => readPassword(file + "-link")).toThrow(/owner-only/);
    chmodSync(file, 0o640);
    expect(() => readPassword(file)).toThrow(/owner-only/);
    chmodSync(dir, 0o755);
    expect(() => privateDir(dir)).toThrow(/private/);
  });
  it("reports wrong passwords without logging credentials or an upstream response", async () => {
    const file = join(temp(), "password"), secret = crypto.randomUUID();
    writeFileSync(file, secret, { mode: 0o600 });
    const output = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    try {
      const request = { post: async (address, options) => {
        expect(options.data.password === secret).toBe(true);
        expect(options.maxRedirects).toBe(0);
        return { ok: () => false, status: () => 401, json: async () => ({ message: secret }) };
      } };
      await expect(openPencil({ context: () => ({ request }) }, { url, passwordFile: file }))
        .rejects.toThrow(/^OpenPencil sign-in failed\. Check the account and password file\.$/);
      expect(output.every(spy => spy.mock.calls.length === 0)).toBe(true);
    } finally { output.forEach(spy => spy.mockRestore()); }
  });
  it("waits out the shared sign-in limit once instead of blaming the password", async () => {
    vi.useFakeTimers();
    const file = join(temp(), "password");
    writeFileSync(file, "right", { mode: 0o600 });
    const reply = status => ({ ok: () => status === 200, status: () => status, json: async () => ({ user: null }) });
    const signIn = async (...statuses) => {
      const post = vi.fn();
      for (const status of statuses) post.mockResolvedValueOnce(reply(status));
      const result = openPencil({ context: () => ({ request: { post } }) }, { url, passwordFile: file }).catch(error => error);
      await vi.advanceTimersByTimeAsync(10000);
      return { post, message: (await result).message };
    };
    const limited = await signIn(429, 429);
    expect(limited.post).toHaveBeenCalledTimes(2);
    expect(limited.message).toMatch(/limiting sign-ins/);
    // The second answer decides, so a wrong password is still reported as one.
    expect((await signIn(429, 401)).message).toMatch(/sign-in failed/);
    expect((await signIn(401)).post).toHaveBeenCalledTimes(1);
  });
});

const frame = { id: "3:5", type: "FRAME", name: "Agreed", x: 4, y: 8, width: 40, height: 80, text: "" };
const stale = { ...frame, name: "Earlier" };
describe("download proof", () => {
  it("checks every layer, including text, geometry, deletion and explicit expectations", () => {
    for (const key of Object.keys(frame)) {
      expect(difference([frame], [{ ...frame, [key]: "changed" }])).toBeTruthy();
    }
    expect(difference([], [frame])).toContain("unexpected");
    expect(difference([frame], [{ ...frame, maskType: "ALPHA" }])).toBe("maskType of layer " + frame.id);
    expect(difference([frame], [frame], "8:9")).toContain("8:9");
    expect(difference([frame], [frame], frame.id)).toBeNull();
  });
  it("ignores commits already in flight when observation begins and pairs new uploads by id", async () => {
    const page = new EventEmitter(), api = url.replace("/documents", "/api/documents");
    const notify = vi.fn(), stop = observeUploads(page, api, notify);
    const create = () => ({ url: () => api + "/uploads", method: () => "POST" });
    const respond = (req, body, status = 200) => page.emit("response", {
      ok: () => status === 200, status: () => status, url: req.url, request: () => req, json: async () => body,
    });
    const commit = (id, status) => respond({ url: () => "https://design.test/api/uploads/" + id + "/commit" },
      { document: { currentRevisionId: "saved-" + id } }, status);
    respond(create(), { id: "old" });
    for (const id of ["new", "other"]) {
      const request = create();
      page.emit("request", request);
      respond(request, { id });
    }
    await Promise.resolve();
    commit("old", 200);
    commit("other", 409);
    commit("new", 200);
    await Promise.resolve();
    expect(notify.mock.calls).toEqual([[null], ["saved-new"]]);
    stop();
    expect(page.listenerCount("response")).toBe(0);
  });

  it("pairs a fast commit even when the create response body is delayed", async () => {
    const page = new EventEmitter(), api = url.replace("/documents", "/api/documents");
    const notify = vi.fn(), stop = observeUploads(page, api, notify);
    const create = { method: () => "POST", url: () => api + "/uploads" };
    const { promise, resolve } = Promise.withResolvers();
    page.emit("request", create);
    page.emit("response", { request: () => create, url: create.url, ok: () => true, json: () => promise });
    page.emit("response", {
      request: () => ({}), url: () => "https://design.test/api/uploads/fast/commit",
      status: () => 200, ok: () => true, json: async () => ({ document: { currentRevisionId: "fresh" } }),
    });
    await Promise.resolve();
    expect(notify).not.toHaveBeenCalled();
    resolve({ id: "fast" });
    await Promise.resolve();
    expect(notify.mock.calls).toEqual([["fresh"]]);
    stop();
  });

  // A parsed file, as the comparison sees it.
  const file = (nodes, variables = [], collections = [], { images = [], ...graph } = {}) => layers({
    ...graph, images: new Map(images.map(hash => [hash, 1])), getAllNodes: () => nodes, variables: new Map(variables.map(item => [item.id, item])),
    variableCollections: new Map(collections.map(item => [item.id, item])),
  });

  function fixture() {
    let notify, revision = "before";
    const session = {
      live: async () => [frame], current: async () => revision, dirty: async () => false, layerName: async id => id,
      press: vi.fn(), download: vi.fn(async id => id === "good" ? [frame] : [stale]),
      async snapshot(expected) {
        if (expected && expected !== revision) return null;
        const pinned = revision;
        return { revision: pinned, read: signal => this.download(pinned, signal) };
      },
      observe(fn) { notify = fn; return () => {}; },
    };
    return { session, upload(id, observed = true) { revision = id; if (observed) notify(id); } };
  }

  it("reproduces a late older upload, a clean but stale file and a competing save", async () => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    session.press.mockImplementationOnce(() => upload("late", false))
      .mockImplementationOnce(() => upload("clean-but-stale"))
      .mockImplementationOnce(() => upload(null))
      .mockImplementationOnce(() => upload("good"));
    const saving = verifySave(session, frame.id);
    await vi.advanceTimersByTimeAsync(16000);
    expect(await saving).toContain("good");
    expect(session.download.mock.calls.map(([id]) => id)).toEqual(["before", "late", "clean-but-stale", "good"]);
  });
  it("rejects a peer upload without the edit, then accepts the next one", async () => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    session.dirty = async () => true;
    session.press.mockImplementationOnce(() => upload("delayed-peer", false))
      .mockImplementationOnce(() => upload("good", false));
    const saving = verifySave(session, frame.id);
    await vi.advanceTimersByTimeAsync(6500);
    await expect(saving).resolves.toContain("good");
    expect(session.download.mock.calls.map(([id]) => id)).toEqual(["before", "delayed-peer", "good"]);
  });

  it("accepts the only upload when another tab saves for the room, if it has the edit", async () => {
    vi.useFakeTimers();
    const run = async saved => {
      const { session, upload } = fixture();
      session.press.mockImplementation(() => upload("peer", false));
      session.download.mockImplementation(async id => id === "before" ? [stale] : saved);
      const saving = verifySave(session, frame.id, 3000).catch(error => error.message);
      await vi.advanceTimersByTimeAsync(3500);
      return saving;
    };
    expect(await run([frame])).toBe("Verified saved revision peer.");
    expect(await run([stale])).toBe("Save timed out: name of layer 3:5.");
  });

  it("compares every stored field, page order, variables and collections", () => {
    const root = { id: "0:0", childIds: ["0:1", "0:2"] };
    const accent = { id: "9:2", name: "Accent", valuesByMode: { "9:1": { r: 1 } } }, theme = { id: "9:0", name: "Theme" };
    const saved = file([root, { ...frame, letterSpacing: 0 }], [accent], [theme]);
    const changed = (node, page = root, variable = accent, collection = theme) =>
      difference(file([page, { ...frame, letterSpacing: 0, ...node }], [variable], [collection]), saved);
    expect(changed({})).toBeNull();
    expect(changed({ letterSpacing: 2 })).toBe("letterSpacing of layer 3:5");
    expect(changed({}, { ...root, childIds: ["0:2", "0:1"] })).toBe("childIds of layer 0:0");
    expect(changed({}, root, { ...accent, valuesByMode: { "9:1": { r: 0 } } })).toBe("valuesByMode of layer 9:2");
    expect(changed({}, root, accent, { ...theme, name: "Brand" })).toBe("name of layer 9:0");
  });

  it("compares page backgrounds, the colour space and image data", () => {
    const page = color => ({ id: "0:1", type: "CANVAS", source: { fig: { rawNodeFields: { backgroundColor: color, guid: color } } } });
    const root = { id: "0:0", childIds: ["0:1"] };
    const saved = (color, documentColorSpace, images) => file([root, page(color)], [], [], { rootId: "0:0", documentColorSpace, images });
    const live = saved("white", "srgb", ["aa"]);
    expect(difference(live, saved("white", "srgb", ["aa"]))).toBeNull();
    expect(difference(live, saved("black", "srgb", ["aa"]))).toBe("background of layer 0:1");
    expect(difference(live, saved("white", "p3", ["aa"]))).toBe("colorSpace of layer 0:0");
    expect(difference(live, saved("white", "srgb", []))).toBe("missing layer image aa");
    // The other way round, this tab hasn't downloaded someone else's image.
    expect(difference(live, saved("white", "srgb", ["aa", "bb"]))).toBeNull();
    // Removing or replacing an image changes the layer that shows it.
    const shown = (...hashes) => file([{ ...frame, fills: hashes.map(imageHash => ({ type: "IMAGE", imageHash })) }], [], [], { images: ["aa", "bb"] });
    expect(difference(shown(), shown("aa"))).toBe("fills of layer 3:5");
    expect(difference(shown("bb"), shown("aa"))).toBe("fills of layer 3:5");
  });

  it("matches the hidden page of variables and styles, which each export gives a new ID", () => {
    const saved = (id, size, library = "Library") => file([
      { id: "0:0", childIds: ["0:1", "0:9", id] }, { id: "0:1", type: "CANVAS", parentId: "0:0", childIds: [] },
      { id: "0:9", type: "CANVAS", name: library, internalOnly: true, parentId: "0:0", childIds: [] },
      { id, type: "CANVAS", name: "Styles", internalOnly: true, parentId: "0:0", childIds: ["7:1"] },
      { ...frame, id: "7:1", type: "TEXT", parentId: id, fontSize: size },
    ]);
    expect(difference(saved("0:2", 12), saved("0:4", 12))).toBeNull();
    expect(difference(saved("0:2", 12), saved("0:4", 14))).toBe("fontSize of layer 7:1");
    expect(difference(saved("0:2", 12), saved("0:4", 12, "Other"))).toBe("childIds of layer 0:0");
    // Two tabs can each add the same page.
    expect(difference(saved("0:2", 12, "Styles"), saved("0:4", 12, "Styles"))).toBeNull();
    expect(difference(saved("0:2", 12, "Styles"), saved("0:4", 14, "Styles"))).toBe("fontSize of layer 7:1");
  });

  it("matches component properties that each export numbers again", () => {
    const button = (id, label = "Label", text = "Pay") => file([
      { ...frame, componentPropertyDefinitions: [{ id, name: label, type: "TEXT" }], variantPropSpecs: [{ propDefId: id, value: "On" }],
        pluginData: [{ pluginId: "open-pencil", key: "behaviour", value: JSON.stringify({
          booleans: { on: { propertyId: id, on: text } }, texts: { label: { propertyId: id } }, parts: { icon: id }, states: { propertyId: id, hover: text } }) }] },
      { ...frame, id: "3:6", componentPropertyReferences: [{ propertyId: id, field: "TEXT" }], componentPropertyAssignments: { [id]: text } },
    ]);
    expect(difference(button("0:2"), button("0:3"))).toBeNull();
    expect(difference(button("0:2"), button("0:3", "Title"))).toBe("componentPropertyDefinitions of layer 3:5");
    const variant = (id, key) => file([
      { ...frame, componentPropertyDefinitions: [{ id, name: "State", type: "VARIANT" }] },
      { ...frame, id: "3:6", variantPropSpecs: [{ propDefId: id, value: "On" }], componentPropertyValues: { [key]: "On" } },
    ]);
    expect(difference(variant("0:2", "0:2"), variant("0:3", "0:3"))).toBeNull();
    expect(difference(variant("0:2", "0:3"), variant("0:3", "0:2"))).toBe("componentPropertyValues of layer 3:6");
    // Text that looks like one of the IDs is still text.
    expect(difference(button("0:2", "0:2", "0:2"), button("0:3", "0:2", "0:2"))).toBeNull();
    expect(difference(button("0:2", "Label", "0:2"), button("0:3", "Label", "0:3"))).toBe("pluginData of layer 3:5");
  });

  it("exports the tab's file without marking its edits as saved", async () => {
    const bytes = new Uint8Array(70000).map((_, i) => i), loaded = [];
    let returned = false;
    const store = {
      getStorageBinding: () => ({ documentId: "doc" }), graph: { getPages: () => [{ id: "0:1" }] },
      loadPageNodes: async id => loaded.push(id),
      saveFigFileCopy: async write => { await write(bytes); returned = true; },
    };
    vi.stubGlobal("window", { openPencil: { getStore: () => store } });
    try {
      expect(Buffer.from(await exportFile("doc"), "base64").equals(Buffer.from(bytes))).toBe(true);
      expect([returned, loaded]).toEqual([false, ["0:1"]]);
      await expect(exportFile("other")).rejects.toThrow();
      store.saveFigFileCopy = async () => { throw Error("export failed"); };
      expect(await exportFile("doc")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("ignores what each tab computes for itself, but not a plugin's data", () => {
    const own = value => [{ pluginId: "open-pencil", key: "textDirection", value }];
    const saved = file([{ ...frame, derivedTextHeight: 10, pluginData: own("AUTO") }]);
    expect(difference(file([{ ...frame, derivedTextHeight: 12, pluginData: [] }]), saved)).toBeNull();
    expect(difference(file([{ ...frame, pluginData: own("RTL") }]), saved)).toBe("pluginData of layer 3:5");
    // Cloud keeps comments itself, so its files never have them.
    const comments = [{ pluginId: "open-pencil", key: "comments", value: "[]" }];
    expect(difference(file([{ ...frame, pluginData: comments }]), saved)).toBeNull();
    expect(difference(file([{ ...frame, pluginData: [{ ...comments[0], pluginId: "other" }] }]), saved)).toBe("pluginData of layer 3:5");
  });

  it("matches layers inside an instance by position, since the file gives them new IDs", async () => {
    const nodes = (ids, text = "Continue", type = "INSTANCE") => [
      { ...frame, id: "1:1", type, childIds: [ids[0], ids[1]] },
      { ...frame, id: ids[0], parentId: "1:1", childIds: [ids[2]] },
      { ...frame, id: ids[1], parentId: "1:1", childIds: [], name: "Icon" },
      { ...frame, id: ids[2], parentId: ids[0], childIds: [], text },
    ];
    const live = ["1:2", "1:3", "1:4"], saved = file(nodes(["0:3", "0:4", "0:5"]));
    expect(difference(file(nodes(live)), saved)).toBeNull();
    expect(difference(file(nodes(live, "Pay")), saved)).toBe("text of layer 1:1/0/0");
    expect(file(nodes(live, "", "FRAME"))[3].id).toBe("1:4");

    // --expect takes the editor's ID.
    const named = (id, type) => {
      const byId = new Map(nodes(live, "", type).map(node => [node.id, node]));
      vi.stubGlobal("window", { openPencil: { getStore: () => ({ graph: { getNode: key => byId.get(key) } }) } });
      try { return layerName(id); } finally { vi.unstubAllGlobals(); }
    };
    expect([named("1:4"), named("1:1"), named("1:4", "FRAME")]).toEqual(["1:1/0/0", "1:1", "1:4"]);
  });
  it("tolerates the float32 origin of a rotated rectangle, but rejects a move", () => {
    const rect = { ...frame, rotation: 30, x: 1, y: 3, width: 50, height: 50 };
    expect(difference([rect], [{ ...rect, x: 1.000000063573637 }])).toBeNull();
    expect(difference([rect], [{ ...rect, x: 1.001 }])).toMatch(/x of layer/);
  });

  it.each([true, false])("preserves sibling order across peer insertions (reverted=%s)", async reverted => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    const parent = (...childIds) => [{ ...frame, childIds }];
    const saved = reverted ? parent("a", "c", "b") : parent("b", "c", "a");
    session.live = vi.fn().mockResolvedValueOnce(parent("b", "a")).mockResolvedValue(saved);
    session.download.mockResolvedValueOnce(parent("a", "b")).mockResolvedValue(saved);
    session.press.mockImplementation(() => upload("fresh"));
    const saving = verifySave(session, frame.id, 1200);
    const check = reverted ? expect(saving).rejects.toThrow(/child order/) : expect(saving).resolves.toContain("fresh");
    await vi.advanceTimersByTimeAsync(1500);
    await check;
  });

  it("rejects a deleted layer reappearing in both the tab and a newer file", async () => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    session.live = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([frame]);
    session.download.mockResolvedValue([frame]);
    session.press.mockImplementation(() => upload("good"));
    const check = expect(verifySave(session, undefined, 1200)).rejects.toThrow(/deleted layer/);
    await vi.advanceTimersByTimeAsync(1500);
    await check;
  });

  it("preserves our edit while accepting a concurrent rename on another layer", async () => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    const other = { ...frame, id: "4:1" }, renamed = { ...other, name: "Peer" };
    session.live = vi.fn().mockResolvedValueOnce([frame, other]).mockResolvedValue([frame, renamed]);
    session.download.mockResolvedValueOnce([stale, other]).mockResolvedValue([frame, renamed]);
    session.press.mockImplementation(() => upload("good"));
    const saving = verifySave(session);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(saving).resolves.toContain("good");
  });

  it("pins the baseline before capturing the tab, even if a peer commits during capture", async () => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    const other = { ...frame, id: "4:1" }, renamed = { ...other, name: "Peer" };
    const snapshot = session.snapshot.bind(session);
    session.snapshot = async expected => {
      await Promise.resolve();
      return snapshot(expected);
    };
    session.live = vi.fn().mockImplementationOnce(async () => {
      upload("peer", false);
      return [frame, other];
    }).mockResolvedValue([frame, renamed]);
    session.download.mockImplementation(async id => id === "before" ? [stale, other] : [frame, renamed]);
    session.press.mockImplementation(() => upload("good"));
    const saving = verifySave(session);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(saving).resolves.toContain("peer");
  });

  it("requires the first commit for a document with no downloadable revision", async () => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    upload(null, false);
    session.download.mockResolvedValueOnce([]).mockResolvedValue([frame]);
    session.press.mockImplementationOnce(() => upload("good"));
    const saving = verifySave(session);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(saving).resolves.toContain("good");
  });

  it("accepts an unchanged file only after downloading it", async () => {
    const { session } = fixture();
    session.download.mockResolvedValue([frame]);
    await expect(verifySave(session)).resolves.toContain("before");
    expect(session.download).toHaveBeenCalledOnce();
    expect(session.press).not.toHaveBeenCalled();
  });
  it.each([true, false])("reports the missing edit within 90 seconds if uploads stall (dirty=%s)", async dirty => {
    vi.useFakeTimers();
    const { session } = fixture();
    session.dirty = async () => dirty;
    session.press.mockImplementation(() => new Promise(() => {}));
    const check = expect(verifySave(session)).rejects.toThrow(/name of layer 3:5/);
    await vi.advanceTimersByTimeAsync(89000);
    await check;
  });
});

describe("detached host", () => {
  const email = "agent@example.test";
  function connection() {
    const socket = join(temp(), "host.sock");
    const send = action => new Promise((resolve, reject) => {
      const client = createConnection(socket);
      client.on("error", reject);
      client.on("data", data => resolve(JSON.parse(data)));
      client.write(JSON.stringify({ email, ...action }) + "\n");
    });
    return { socket, send };
  }
  it("expires two hours after the last renewal", () => {
    vi.useFakeTimers();
    const close = vi.fn(), lifetime = lease(close);
    vi.advanceTimersByTime(7100000);
    lifetime.renew();
    vi.advanceTimersByTime(7199999);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledOnce();
  });
  it("reuses the same document, refuses another account, serializes saves and stops", async () => {
    const { socket, send } = connection();
    const close = vi.fn(async () => {});
    let finish;
    const open = vi.fn(async () => ({
      ready: async () => true, close, save: () => new Promise(resolve => { finish = resolve; }),
    }));
    const instance = await host({ socket, email }, open);
    try {
      expect((await send({ action: "start" })).ok).toBe(true);
      expect((await send({ action: "start", email: "different" })).ok).toBe(false);
      expect(open).toHaveBeenCalledOnce();
      const first = send({ action: "save" });
      await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
      expect((await send({ action: "save" })).ok).toBe(false);
      finish("verified");
      expect((await first).ok).toBe(true);
      expect((await send({ action: "stop" })).ok).toBe(true);
      expect(close).toHaveBeenCalledOnce();
    } finally { await instance.close(); }
  });
  it("says how to recover while the editor is offline but still signed in", async () => {
    const close = vi.fn(), { socket, send } = connection();
    const instance = await host({ socket, email }, async () => ({ ready: async () => false, expired: async () => false, close }));
    try {
      expect(await send({ action: "start" })).toMatchObject({ ok: false, message: expect.stringContaining("run stop, then start") });
      expect(close).not.toHaveBeenCalled();
    } finally { await instance.close(); }
  });
});

it("keeps the live editing and submission sequence on every published skill surface", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const pattern of [
    "packages/chorus-dsh/skills/*-chorus",
    "packages/chorus-hermes/chorus/skills/*",
    "packages/chorus-pi/skills/*",
    "packages/openclaw-plugin/skills/*",
    "plugins/chorus/skills/*",
    "public/agy-plugin/skills/chorus-*",
    "public/chorus-plugin/skills/*",
    "public/kiro-plugin/.kiro/skills/chorus-*",
    "public/skill/*-chorus",
  ]) {
    for (const skill of ["proposal", "develop"]) {
      const path = pattern.replace("*", skill) + "/SKILL.md";
      const content = await readFile(path, "utf8");
      let cursor = content.indexOf("#### Live editing in OpenPencil Cloud");
      expect(cursor, path).toBeGreaterThan(0);
      for (const step of ["workspace admin", "`design:admin`", "OpenPencil server address", "Don't take it from `agentConnection`", "`expectedBaseUrl`", "`PUT /api/design/credentials/openpencil`", "remove the grant", "/mcp",
        "design-tab start", "Edit", "design-tab save", "design_list_assets", "design_snapshot",
        "sourceSavedAt", "designer_agent", "proposal:write", "design-tab stop"]) {
        cursor = content.indexOf(step, cursor + 1);
        expect(cursor, path + " missing " + step).toBeGreaterThan(0);
      }
      // Only a workspace admin can read it, so an agent can't follow a step that points there.
      expect(content, path).not.toContain("config.baseUrl");
    }
  }
});

it("names the first CLI version whose design-tab can verify a save in every CLI skill", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const skills of ["packages/chorus-dsh/skills", "packages/chorus-hermes/chorus/skills", "packages/chorus-pi/skills",
    "packages/openclaw-plugin/skills", "plugins/chorus/skills", "public/agy-plugin/skills", "public/chorus-plugin/skills",
    "public/kiro-plugin/.kiro/skills"]) {
    expect(await readFile(skills + "/chorus-cli/SKILL.md", "utf8"), skills).toContain("`chorus design-tab` needs DeMark's 0.25.0-demark.4 or later");
  }
});
