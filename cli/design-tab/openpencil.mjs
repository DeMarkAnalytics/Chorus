import { constants, openSync, closeSync, fstatSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { TabError, toolsDir } from "./browser.mjs";

export function documentURL(value) {
  let url;
  try { url = new URL(value); } catch { /* Invalid input below. */ }
  if (!url || url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
      !/^\/documents\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(url.pathname)) {
    throw new TabError("Use --url https://<server>/documents/<document UUID>.");
  }
  return url.href;
}

export function readPassword(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid() || st.mode & 0o077 || st.size > 16384) throw Error();
    const password = readFileSync(fd, "utf8").replace(/\r?\n$/, "");
    if (!password) throw Error();
    return password;
  } catch {
    throw new TabError("Use a nonempty, owner-only password file (chmod 600).");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

async function liveLayers(page, id) {
  return page.evaluate(async documentId => {
    const store = window.openPencil.getStore();
    if (store.getStorageBinding()?.documentId !== documentId) throw Error();
    for (const page of store.graph.getPages()) await store.loadPageNodes(page.id);
    return [...store.graph.getAllNodes()].filter(n => n.id !== store.graph.rootId)
      .map(({ id, type, name, x, y, width, height, text }) => ({ id, type, name, x, y, width, height, text }));
  }, id);
}

// Parsing can take tens of seconds. Keep it off the host event loop so stop,
// lease expiry and the save deadline still work on large or malformed files.
function parseFile(bytes, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./parse.mjs", import.meta.url), {
      workerData: { toolsDir, bytes }, transferList: [bytes.buffer],
    });
    const cancel = () => worker.terminate();
    signal.addEventListener("abort", cancel, { once: true });
    worker.once("message", layers => {
      resolve(layers);
      worker.terminate();
    });
    worker.once("error", () => reject(new TabError("Cannot parse the saved file. Check @open-pencil/core@0.18.0.")));
    worker.once("exit", () => {
      signal.removeEventListener("abort", cancel);
      reject(new TabError("Saved file parser stopped."));
    });
  });
}

export async function openPencil(page, { url, email, passwordFile }) {
  const { origin, pathname } = new URL(url);
  const id = pathname.split("/").pop();
  const api = origin + "/api" + pathname;
  const request = page.context().request;
  const headers = { Origin: origin };
  const login = await request.post(origin + "/api/auth/sign-in/email", {
    headers, data: { email, password: readPassword(passwordFile) }, maxRedirects: 0, timeout: 15000,
  });
  if (!login.ok() || !(await login.json()).user) throw new TabError("OpenPencil sign-in failed. Check the account and password file.");
  await login.dispose();

  const rooms = new Set();
  page.on("websocket", socket => {
    const relay = new URL(socket.url());
    if (relay.pathname !== "/api/collaboration/relay" || relay.searchParams.get("document") !== id) return;
    socket.on("framereceived", ({ payload }) => {
      // OpenPencil 0.18 relay SERVER_WELCOME, after the ticket is admitted.
      if (payload[0] === 0) rooms.add(socket);
    });
    socket.on("close", () => rooms.delete(socket));
  });

  async function json(address, data) {
    const response = await request.fetch(address, {
      method: data ? "POST" : "GET", data, headers, maxRedirects: 0, timeout: 8000,
    });
    try {
      if (!response.ok()) throw new TabError("OpenPencil request failed. Check document access and session.");
      return await response.json();
    } finally { await response.dispose(); }
  }

  async function ready() {
    if (!rooms.size) return false;
    try {
      const read = await json(api + "/tools/read", { name: "list_pages", args: {} });
      return read.ok === true && rooms.size > 0 &&
        await page.evaluate(id => {
          const store = window.openPencil.getStore();
          return store.getStorageBinding()?.documentId === id && store.state.roomKeepsEdits;
        }, id);
    } catch { return false; }
  }

  async function current() {
    return (await json(api + "/summary")).document.currentRevisionId;
  }

  async function download(revision, signal) {
    const { document } = await json(api);
    if (document.revisionId !== revision) return null;
    const { url, headers } = document.download;
    if (origin.startsWith("https:") && new URL(url).protocol !== "https:") {
      throw new TabError("Refusing insecure storage URL.");
    }
    // Node fetch has no browser cookie jar. Only the signed storage request
    // goes to this origin. The CLI child loads NODE_EXTRA_CA_CERTS at startup.
    const result = await fetch(url, { headers, signal, redirect: "error" });
    if (!result.ok) throw new TabError("Saved file download failed.");
    const bytes = new Uint8Array(await result.arrayBuffer());
    if (bytes.length !== document.byteSize || createHash("sha256").update(bytes).digest("base64") !== document.checksum) {
      throw new TabError("Saved file failed its integrity check.");
    }
    return parseFile(bytes, signal);
  }

  return {
    ready,
    expired: async () => !(await json(origin + "/api/auth/get-session"))?.user,
    save: expect => verifySave({
      current, download, live: () => liveLayers(page, id),
      dirty: () => page.evaluate(() => window.openPencil.getStore().hasUnsavedChanges()),
      press: () => page.keyboard.press("Control+s"),
      observe: notify => observeUploads(page, api, notify),
    }, expect),
  };
}

// Match both ends by upload ID. A commit observed after the shortcut may
// belong to an earlier upload that missed the latest edit.
export function observeUploads(page, api, notify) {
  const requests = new Set(), uploads = new Set();
  const create = api + "/uploads";
  const commit = new URL(api).origin + "/api/uploads/";
  function started(req) {
    if (req.method() === "POST" && req.url() === create) requests.add(req);
  }
  async function finished(response) {
    const url = response.url();
    try {
      if (requests.delete(response.request())) {
        if (response.ok()) uploads.add((await response.json()).id);
        else if (response.status() === 409) notify(null);
      } else if (url.startsWith(commit) && url.endsWith("/commit") &&
          uploads.delete(url.slice(commit.length, -"/commit".length))) {
        if (response.status() === 409) notify(null);
        else if (response.ok()) notify((await response.json()).document.currentRevisionId);
      }
    } catch { /* An incomplete response is never proof. */ }
  }
  page.on("request", started);
  page.on("response", finished);
  return () => { page.off("request", started); page.off("response", finished); };
}

export function difference(live, saved, expect, allowAdditions = false) {
  const byId = new Map(saved.map(node => [node.id, node]));
  if (expect && (!byId.has(expect) || !live.some(node => node.id === expect))) return "expected layer " + expect;
  for (const layer of live) {
    const found = byId.get(layer.id);
    if (!found) return "missing layer " + layer.id;
    // A CANVAS is an unbounded page, not a layer. The editor reports
    // 0×0 while the .fig reader synthesizes 100×100 for the same page.
    const fields = layer.type === "CANVAS" ? ["type", "name"] : ["type", "name", "text", "x", "y", "width", "height"];
    for (const key of fields) {
      const a = layer[key], b = found[key];
      // .fig coordinates round-trip as single precision floats.
      if (a !== b && !(typeof a === "number" && typeof b === "number" && Math.fround(a) === Math.fround(b))) {
        return key + " of layer " + layer.id;
      }
    }
    byId.delete(layer.id);
  }
  return !allowAdditions && byId.size ? "unexpected layer " + byId.keys().next().value : null;
}

export async function verifySave(session, expect, limit = 88000) {
  const controller = new AbortController();
  const { signal } = controller;
  let reason = "no verified revision", timer;
  const committed = new Set();
  let conflict = false;
  const unsubscribe = session.observe(revision => {
    if (revision) committed.add(revision);
    else conflict = true;
  });

  async function run() {
    const [initial, target] = await Promise.all([session.current(), session.live()]);
    const unchanged = !(await session.dirty());
    let nextPress = 0, checked, firstChange;
    while (!signal.aborted) {
      const revision = await session.current();
      signal.throwIfAborted();
      // A collaborator may be the room's elected uploader. Cloud checks
      // baseRevisionId at upload creation AND commit. The first revision
      // change could be from before our call. Its successor necessarily
      // started afterwards, even if another editor made both uploads.
      if (revision && revision !== initial) firstChange ??= revision;
      const fresh = committed.has(revision) || (firstChange && revision !== firstChange && revision !== initial);
      if (revision && revision !== checked && (fresh || (unchanged && revision === initial))) {
        const saved = await session.download(revision, signal);
        signal.throwIfAborted();
        if (!saved) continue;
        checked = revision;
        // Other people can add layers during a save. Preserve the original
        // target and require all additions to match the final live graph.
        reason = difference(target, saved, expect, true) || difference(await session.live(), saved, expect);
        if (!reason && await session.current() === revision) return "Verified saved revision " + revision + ".";
        reason ||= "revision changed during verification";
      }
      if (conflict || Date.now() >= nextPress) {
        conflict = false;
        nextPress = Date.now() + 5000;
        signal.throwIfAborted();
        await session.press();
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  try {
    return await Promise.race([run(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TabError("Save timed out: " + reason + ".")), limit);
    })]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    unsubscribe();
  }
}
