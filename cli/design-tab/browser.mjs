import { execFileSync } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

export class TabError extends Error {}

export const toolsDir = join(homedir(), ".chorus", "design-tab");
export const install = 'npm install --prefix "$HOME/.chorus/design-tab" --save-exact playwright-core@1.66.0 @open-pencil/core@0.19.0';

export function ownerUid() {
  if (typeof process.getuid !== "function") {
    throw new TabError("Design tabs require POSIX file ownership and Unix sockets. Use a Linux devbox.");
  }
  return process.getuid();
}

export function privateDir(path) {
  const uid = ownerUid();
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077)) {
    throw new TabError("Design tab directory must be private and owned by this user (0700).");
  }
  return path;
}

export function chromePath(chrome) {
  const paths = chrome ? [resolve(chrome)] : (process.env.PATH ?? "").split(":").filter(Boolean)
    .flatMap(dir => ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map(name => join(dir, name)));
  for (const path of paths) {
    try {
      accessSync(path, constants.X_OK);
      if (lstatSync(path).isDirectory()) continue;
      return path;
    } catch { /* Try the next system install. */ }
  }
  throw new TabError("Chrome not found. Install system Chrome or specify its executable with --chrome.");
}

// Chrome on Linux uses an NSS database under HOME (XDG data since M146).
// Trust this CA only for the disposable profile, never in the user's browser.
function trustCA(home, file) {
  const db = join(home, ".local/share/pki/nssdb");
  mkdirSync(db, { recursive: true });
  // Earlier Chrome releases look in ~/.pki instead.
  symlinkSync(join(home, ".local/share/pki"), join(home, ".pki"));
  const run = (...args) => execFileSync("certutil", ["-d", "sql:" + db, ...args],
    { stdio: "ignore", timeout: 5000 });
  try {
    run("-N", "--empty-password");
    run("-A", "-n", "design-tab", "-t", "C,,", "-i", file);
  } catch {
    throw new TabError("Cannot trust --ca-file. Check the PEM certificate and install libnss3-tools (certutil).");
  }
}

export async function openTab(options, adapter, onClose) {
  const executablePath = chromePath(options.chrome);
  const { chromium } = await import(pathToFileURL(join(toolsDir, "node_modules/playwright-core/index.mjs")).href)
    .catch(() => { throw new TabError("Install the design tab tools with " + install); });
  const home = mkdtempSync(join(options.runtime, "profile-"));
  let browser;
  try {
    if (options.caFile) trustCA(home, options.caFile);
    browser = await chromium.launchPersistentContext(join(home, "chrome"), {
      executablePath, headless: true, chromiumSandbox: process.env.CHORUS_DESIGN_TAB_CONTAINER !== "1",
      env: { HOME: home, PATH: process.env.PATH, LANG: "en_US.UTF-8" },
    }).catch(() => { throw new TabError("Chrome failed to start. Check the executable and sandbox support."); });
    const page = browser.pages()[0] ?? await browser.newPage();
    const session = await adapter(page, options);
    await page.goto(options.url, { waitUntil: "domcontentloaded" });
    const until = Date.now() + 60000;
    while (!(await session.ready())) {
      if (Date.now() >= until || page.isClosed()) {
        throw new TabError("Editor did not join the document or answer a read-only tool call.");
      }
      await sleep(500);
    }
    page.once("close", onClose);
    return { ...session, close };
  } catch (error) {
    await close();
    throw error;
  }

  async function close() {
    await browser?.close().catch(() => {});
    rmSync(home, { recursive: true, force: true });
  }
}
