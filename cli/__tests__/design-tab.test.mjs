import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chromePath, privateDir } from "../design-tab/browser.mjs";
import { layers } from "../design-tab/layers.mjs";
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

  it("checks page order on the synthetic root without comparing root geometry", async () => {
    const project = (childIds, width) => layers({
      rootId: "root", getAllNodes: () => [{ id: "root", childIds, width }],
    });
    const saved = await project(["a", "b"], 100);
    expect(difference(await project(["a", "b"], 0), saved)).toBeNull();
    expect(difference(await project(["b", "a"], 0), saved)).toMatch(/childIds/);
  });

  function fixture() {
    let notify, revision = "before";
    const session = {
      live: async () => [frame], current: async () => revision, dirty: async () => false, saves: async () => true,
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
    expect(session.download.mock.calls.map(([id]) => id)).toEqual(["before", "clean-but-stale", "good"]);
  });
  it("accepts a peer upload only after seeing it supersede a post-call revision", async () => {
    vi.useFakeTimers();
    const { session, upload } = fixture();
    session.dirty = async () => true;
    session.press.mockImplementationOnce(() => upload("delayed-peer", false))
      .mockImplementationOnce(() => upload("good", false));
    const saving = verifySave(session, frame.id);
    await vi.advanceTimersByTimeAsync(6500);
    await expect(saving).resolves.toContain("good");
    expect(session.download.mock.calls.map(([id]) => id)).toEqual(["before", "good"]);
  });

  it("accepts the only upload when another tab saves for the room", async () => {
    vi.useFakeTimers();
    const run = async (saves, saved) => {
      const { session, upload } = fixture();
      session.saves = async () => saves;
      session.press.mockImplementation(() => upload("peer", false));
      session.download.mockImplementation(async id => id === "before" ? [stale] : saved);
      const saving = verifySave(session, frame.id, 3000).catch(error => error.message);
      await vi.advanceTimersByTimeAsync(3500);
      return saving;
    };
    expect(await run(false, [frame])).toBe("Verified saved revision peer.");
    expect(await run(false, [stale])).toBe("Save timed out: name of layer 3:5.");
    expect(await run(true, [frame])).toBe("Save timed out: name of layer 3:5.");
  });

  it("ignores synthetic page geometry and retains actual paint changes", async () => {
    const project = node => layers({ getAllNodes: () => [node] });
    const page = { ...frame, type: "CANVAS", width: 0, height: 0 };
    expect(difference(await project(page), await project({ ...page, width: 100, height: 100 }))).toBeNull();
    expect(difference(await project(page), await project({ ...page, name: "Renamed" }))).toMatch(/name/);
    const red = await project({ ...frame, fills: [{ color: { r: 1 } }] });
    const blue = await project({ ...frame, fills: [{ color: { r: 0 } }] });
    expect(difference(red, blue, frame.id)).toMatch(/fills/);
  });

  it("accepts the border and effect defaults the file reader fills in, but not real changes", async () => {
    const project = node => layers({ getAllNodes: () => [{ ...frame, ...node }] });
    const border = { type: "SOLID", color: { r: 1 }, weight: 1, align: "INSIDE", cap: "NONE", join: "MITER" };
    const shadow = { type: "DROP_SHADOW", color: { a: 0.2 }, offset: { x: 0, y: 4 }, radius: 12, spread: 0, visible: true };
    const blur = { ...shadow, type: "LAYER_BLUR" };
    const read = { blendMode: "NORMAL", showShadowBehindNode: true };
    const live = await project({ strokes: [border], effects: [shadow, blur] });
    const saved = (stroke, effect) => project({
      strokes: [{ ...border, blendMode: "NORMAL", dashPattern: [], ...stroke }],
      effects: [{ ...shadow, ...read, ...effect }, { ...blur, ...read, type: "FOREGROUND_BLUR" }],
    });
    expect(difference(live, await saved())).toBeNull();
    expect(difference(live, await saved({ dashPattern: [4, 2] }))).toMatch(/strokes/);
    expect(difference(live, await saved({ weight: 2 }))).toMatch(/strokes/);
    expect(difference(live, await saved({}, { radius: 13 }))).toMatch(/effects/);
    expect(difference(live, await saved({}, { blendMode: "MULTIPLY" }))).toMatch(/effects/);
    expect(difference(live, await saved({}, { showShadowBehindNode: false }))).toMatch(/effects/);
  });

  it("matches layers inside an instance by position, since the file gives them new IDs", async () => {
    const project = (ids, text = "Continue") => layers({ getAllNodes: () => [
      { ...frame, id: "1:1", type: "INSTANCE", childIds: [ids[0], ids[1]] },
      { ...frame, id: ids[0], parentId: "1:1", childIds: [ids[2]] },
      { ...frame, id: ids[1], parentId: "1:1", childIds: [], name: "Icon" },
      { ...frame, id: ids[2], parentId: ids[0], childIds: [], text },
    ] });
    const live = await project(["1:2", "1:3", "1:4"]);
    expect(live[0].id).toBe("1:1");
    expect(difference(live, await project(["0:3", "0:4", "0:5"]))).toBeNull();
    expect(difference(live, await project(["0:3", "0:4", "0:5"], "Pay"))).toBe("text of layer 1:1/0/0");
    const renamed = await layers({ getAllNodes: () => [{ ...frame, id: "1:1", childIds: ["1:2"] }, { ...frame, id: "1:2", parentId: "1:1" }] });
    expect(renamed[1].id).toBe("1:2");
    const { session } = fixture();
    session.live = async () => live;
    session.download.mockResolvedValue(await project(["0:3", "0:4", "0:5"]));
    expect(await verifySave(session, "1:4")).toBe("Verified saved revision before.");
  });
  it("ignores the hidden page that a file stores its variables on", async () => {
    const project = pages => layers({ rootId: "0:0", getAllNodes: () => [
      { id: "0:0", childIds: pages.map(page => page.id) }, ...pages,
      ...pages.map(page => ({ ...frame, id: page.id + "1", parentId: page.id, childIds: [] })),
    ] });
    const shown = { id: "0:1", type: "CANVAS", name: "Page 1", parentId: "0:0", childIds: ["0:11"] };
    const hidden = { id: "0:2", type: "CANVAS", name: "Internal Only Canvas", parentId: "0:0", childIds: ["0:21"] };
    const live = await project([shown]);
    expect(difference(live, await project([shown, { ...hidden, internalOnly: true }]))).toBeNull();
    expect(difference(live, await project([shown, hidden]))).toBe("childIds of layer 0:0");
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
    await expect(saving).resolves.toContain("good");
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
      for (const step of ["design:admin", "credentials/openpencil", "remove the grant", "/mcp",
        "design-tab start", "Edit", "design-tab save", "design_list_assets", "design_snapshot",
        "sourceSavedAt", "designer_agent", "proposal:write", "design-tab stop"]) {
        cursor = content.indexOf(step, cursor + 1);
        expect(cursor, path + " missing " + step).toBeGreaterThan(0);
      }
    }
  }
});
