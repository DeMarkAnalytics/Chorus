import { createServer } from "node:net";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { openTab, TabError } from "./browser.mjs";
import { openPencil } from "./openpencil.mjs";

const success = message => ({ ok: true, message });
const failure = error => ({ ok: false, message: error instanceof TabError ? error.message :
  "Cannot open or verify the editor. Check the URL, CA and account." });

export function lease(close, duration = 2 * 60 * 60 * 1000) {
  const timer = setTimeout(close, duration);
  return { renew: () => timer.refresh(), cancel: () => clearTimeout(timer) };
}

export async function host(options, open = openTab, duration) {
  let tab, closing, saving = false;
  const server = createServer(socket => {
    socket.on("error", () => {});
    const lines = createInterface({ input: socket });
    lines.once("line", async line => {
      lines.close();
      try { socket.end(JSON.stringify(await handle(JSON.parse(line)))); }
      catch (error) { socket.end(JSON.stringify(failure(error))); }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", () => reject(new TabError("A tab for this document is already starting.")));
    server.listen(options.socket, resolve);
  });
  let lifetime;
  function close() {
    if (!closing) {
      lifetime?.cancel();
      server.close();
      closing = tab?.close() ?? Promise.resolve();
    }
    return closing;
  }

  async function handle({ action, expect, email }) {
    if (!tab) throw new TabError("Design tab is still starting.");
    if (action === "stop") {
      await close();
      return success("Design tab stopped.");
    }
    if (action === "start" && email !== options.email) {
      throw new TabError("Another account has this document open. Stop its tab first.");
    }
    if (action === "start" || action === "status") {
      if (await tab.ready()) {
        lifetime.renew();
        return success("Design tab open. Lease renewed for two hours.");
      }
      if (action === "start" && !saving && await tab.expired()) {
        await close();
        return { expired: true };
      }
      throw new TabError("Editor disconnected or session expired. Run start again. If that keeps failing, run stop, then start.");
    }
    if (action !== "save" || saving) throw new TabError("Save already in progress.");
    saving = true;
    try { return success(await tab.save(expect)); }
    finally { saving = false; }
  }

  try {
    tab = await open(options, openPencil, close);
    lifetime = lease(close, duration);
    return { close, reply: success("Design tab open.") };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.send && process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.once("message", async options => {
    try {
      const { close, reply } = await host(options);
      process.once("SIGTERM", close);
      process.once("SIGINT", close);
      process.send(reply);
    } catch (error) {
      process.send(failure(error));
    }
  });
}
