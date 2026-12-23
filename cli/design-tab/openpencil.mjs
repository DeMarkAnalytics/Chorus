import { constants, openSync, closeSync, fstatSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { exportFile, image, layerName } from "./layers.mjs";
import { Worker } from "node:worker_threads";
import { TabError, toolsDir, ownerUid } from "./browser.mjs";

export function documentURL(value) {
  let url;
  try { url = new URL(value); } catch { /* Invalid input below. */ }
  if (!url || url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
      !/^\/documents\/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(url.pathname)) {
    throw new TabError("Use --url https://<server>/documents/<document UUID>.");
  }
  return url.origin + url.pathname.toLowerCase();
}

export function readPassword(file) {
  const uid = ownerUid();
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== uid || st.mode & 0o077 || st.size > 16384) throw Error();
    const password = readFileSync(fd, "utf8").replace(/\r?\n$/, "");
    if (!password) throw Error();
    return password;
  } catch {
    throw new TabError("Use a nonempty, owner-only password file (chmod 600).");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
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
  const signIn = () => request.post(origin + "/api/auth/sign-in/email", {
    headers, data: { email, password: readPassword(passwordFile) }, maxRedirects: 0, timeout: 15000,
  });
  let login = await signIn();
  // OpenPencil allows three sign-ins per ten seconds, shared by everyone behind one proxy.
  if (login.status() === 429) {
    await new Promise(resolve => setTimeout(resolve, 10000));
    login = await signIn();
  }
  if (login.status() === 429) throw new TabError("OpenPencil is limiting sign-ins. Wait a minute, then run start again.");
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

  async function snapshot(expectedRevision) {
    // A brand new document has no download until its first commit.
    if (!expectedRevision && !(await current())) return { revision: null, read: async () => [] };
    const { document } = await json(api);
    if (expectedRevision && document.revisionId !== expectedRevision) return null;
    return { revision: document.revisionId, read: signal => download(document, signal) };
  }

  async function download(document, signal) {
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
    // Cloud keeps images beside the file, and lists the ones it holds.
    return [...await parseFile(bytes, signal), ...document.images.map(({ name }) => image(name))];
  }

  // Through the same writer and parser as the saved file, so equal documents compare equal.
  async function live(signal) {
    let file;
    try { file = await page.evaluate(exportFile, id); }
    catch { throw new TabError("OpenPencil cannot export this document, so it cannot save it either. Open it in the editor and check for a save error."); }
    return parseFile(new Uint8Array(Buffer.from(file, "base64")), signal);
  }

  return {
    ready,
    expired: async () => !(await json(origin + "/api/auth/get-session"))?.user,
    save: expect => verifySave({
      current, snapshot, live,
      layerName: layer => page.evaluate(layerName, layer),
      dirty: () => page.evaluate(() => window.openPencil.getStore().hasUnsavedChanges()),
      press: () => page.keyboard.press("Control+s"),
      observe: notify => observeUploads(page, api, notify),
    }, expect),
  };
}

// Match both ends by upload ID. A commit observed after the shortcut may
// belong to an earlier upload that missed the latest edit.
export function observeUploads(page, api, notify) {
  const requests = new Set(), uploads = new Set(), commits = new Map();
  // The browser can commit while Playwright is still reading the create
  // response body. Join the two results in either order, within this save.
  function match(id) {
    if (!commits.has(id) || !uploads.delete(id)) return;
    notify(commits.get(id));
    commits.delete(id);
  }
  const create = api + "/uploads";
  const commit = new URL(api).origin + "/api/uploads/";
  function started(req) {
    if (req.method() === "POST" && req.url() === create) requests.add(req);
  }
  async function finished(response) {
    const url = response.url();
    try {
      if (requests.delete(response.request())) {
        if (response.ok()) {
          const { id } = await response.json();
          uploads.add(id);
          match(id);
        } else if (response.status() === 409) notify(null);
      } else if (url.startsWith(commit) && url.endsWith("/commit")) {
        const id = url.slice(commit.length, -"/commit".length);
        if (response.status() === 409) commits.set(id, null);
        else if (response.ok()) commits.set(id, (await response.json()).document.currentRevisionId);
        match(id);
      }
    } catch { /* An incomplete response is never proof. */ }
  }
  page.on("request", started);
  page.on("response", finished);
  return () => { page.off("request", started); page.off("response", finished); };
}

// .fig stores floats at single precision, including paint channels.
function same(a, b) {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Math.fround(a) === Math.fround(b);
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => same(a[k], b[k]));
}

// Rotation is encoded as a float32 transform around the layer center.
// Reconstructing its origin can move it by a fraction of a pixel.
function matches(a, b, key) {
  if (["x", "y", "rotation"].includes(key) && Math.abs(a?.[key] - b?.[key]) < 0.0001) return true;
  return same(a?.[key], b?.[key]);
}

export function difference(live, saved, expect) {
  const byId = new Map(saved.map(node => [node.id, node]));
  if (expect && (!byId.has(expect) || !live.some(node => node.id === expect))) return "expected layer " + expect;
  for (const layer of live) {
    const found = byId.get(layer.id);
    if (!found) return "missing layer " + layer.id;
    for (const key of Object.keys({ ...layer, ...found })) {
      if (!matches(layer, found, key)) return key + " of layer " + layer.id;
    }
    byId.delete(layer.id);
  }
  // This tab may not have downloaded an image that another tab added.
  const extra = [...byId.values()].find(layer => layer.type !== "IMAGE");
  return extra ? "unexpected layer " + extra.id : null;
}

// Keep edits that were outstanding at invocation, including deletions.
// Peers may still change other layers while the upload is in flight.
function outstanding(initial, target) {
  const before = new Map(initial.filter(n => n.type !== "IMAGE").map(n => [n.id, n]));
  const edits = [];
  for (const layer of target) {
    const old = before.get(layer.id);
    before.delete(layer.id);
    const fields = Object.keys(layer).filter(key => key !== "childIds" && !matches(old, layer, key));
    // Check relative order without freezing the list against peer insertions.
    const order = !same(old?.childIds, layer.childIds) && layer.childIds?.length > 1
      ? new Set(layer.childIds) : null;
    if (fields.length || order) edits.push({ layer, fields, order });
  }
  return saved => {
    const now = new Map(saved.map(n => [n.id, n]));
    for (const id of before.keys()) if (now.has(id)) return "deleted layer " + id;
    for (const { layer, fields, order } of edits) {
      const found = now.get(layer.id);
      if (!found) return "missing layer " + layer.id;
      if (order) {
        const children = new Set(found.childIds);
        if (!same(layer.childIds.filter(id => children.has(id)), found.childIds.filter(id => order.has(id)))) {
          return "child order of layer " + layer.id;
        }
      }
      for (const key of fields) {
        if (!matches(layer, found, key)) return key + " of layer " + layer.id;
      }
    }
    return null;
  };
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
    // Read the revision and signed URL together so a racing peer commit
    // cannot invalidate a separate summary lookup while we fetch the file.
    // Pin it before reading the tab. A later peer rename must not become
    // part of the baseline against which we infer our own pending edits.
    const { revision: initial, read } = await session.snapshot();
    const [original, target] = await Promise.all([read(signal), session.live(signal)]);
    signal.throwIfAborted();
    if (expect) expect = await session.layerName(expect);
    const pending = outstanding(original, target);
    const mismatch = difference(target, original, expect);
    if (mismatch) reason = mismatch;
    else if (initial && !(await session.dirty())) {
      reason = difference(await session.live(signal), original, expect);
      if (!reason && await session.current() === initial) return "Verified saved revision " + initial + ".";
      reason ||= "revision changed during verification";
    }
    let nextPress = 0, checked;
    while (!signal.aborted) {
      const revision = await session.current();
      signal.throwIfAborted();
      // One tab saves for the whole room, and it may not be this one. The comparison covers the
      // whole document, so it proves the save whoever uploaded the file.
      if (revision && revision !== checked && (revision !== initial || committed.has(revision))) {
        const snapshot = await session.snapshot(revision);
        signal.throwIfAborted();
        if (!snapshot) continue;
        const saved = await snapshot.read(signal);
        signal.throwIfAborted();
        checked = revision;
        reason = pending(saved) || difference(await session.live(signal), saved, expect);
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
