import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { TabError, install, privateDir, toolsDir } from "./browser.mjs";
import { documentURL } from "./openpencil.mjs";

const usage = `chorus design-tab start --url URL --email EMAIL --password-file FILE [--chrome PATH] [--ca-file PEM]
chorus design-tab status --url URL
chorus design-tab save --url URL [--expect NODE_ID]
chorus design-tab stop --url URL

Use an OpenPencil /documents/<id> URL and an owner-only password file (0600).
Start or status renews the two-hour lease. Save checks the downloaded revision.
Linux setup (system Chrome, plus certutil for a private CA):
  ${install}
`;

function parse(args) {
  const [action, ...rest] = args;
  if (!["start", "status", "save", "stop"].includes(action)) throw new TabError(usage);
  const flags = ["url"];
  if (action === "start") flags.push("email", "password-file", "chrome", "ca-file");
  if (action === "save") flags.push("expect");
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options: Object.fromEntries(flags.map(k => [k, { type: "string" }])) }));
  } catch { throw new TabError(usage); }
  // Since OpenPencil 0.19, a layer inside an instance is I<instance>;<layer>.
  if (values.expect !== undefined && !/^(\d+:\d+|I\d+:\d+(;\d+:\d+)+)$/.test(values.expect)) {
    throw new TabError("Use --expect with a layer ID such as 12:34.");
  }
  const url = documentURL(values.url);
  const runtime = privateDir(join(toolsDir, "run"));
  const key = createHash("sha256").update(url).digest("hex").slice(0, 32);
  const options = { action, url, runtime, socket: join(runtime, key + ".sock"), expect: values.expect };
  if (action === "start") {
    if (!values.email || !values["password-file"]) throw new TabError(usage);
    options.email = values.email;
    options.passwordFile = resolve(values["password-file"]);
    options.chrome = values.chrome && resolve(values.chrome);
    options.caFile = values["ca-file"] && resolve(values["ca-file"]);
  }
  return options;
}

function request(options) {
  return new Promise((resolve, reject) => {
    // Discard only the stale socket we tried, never a concurrently started tab.
    const original = lstatSync(options.socket, { throwIfNoEntry: false });
    const client = createConnection(options.socket);
    let response = "";
    client.setTimeout(options.action === "save" ? 89500 : 15000, () => client.destroy(new TabError("Tab timed out.")));
    client.on("connect", () => client.write(JSON.stringify({
      action: options.action, expect: options.expect, email: options.email,
    }) + "\n"));
    client.on("data", chunk => { response += chunk; });
    client.on("end", () => {
      try { resolve(JSON.parse(response)); } catch { reject(new TabError("Tab disconnected.")); }
    });
    client.on("error", error => {
      if (error.code === "ENOENT") return resolve(null);
      if (error.code === "ECONNREFUSED") {
        try {
          if (original?.ino === lstatSync(options.socket).ino) unlinkSync(options.socket);
        } catch { /* Already removed. */ }
        return resolve(null);
      }
      reject(error);
    });
  });
}

function launch(options) {
  return new Promise((resolve, reject) => {
    const env = { HOME: process.env.HOME, PATH: process.env.PATH,
      CHORUS_DESIGN_TAB_CONTAINER: process.env.CHORUS_DESIGN_TAB_CONTAINER,
      NODE_EXTRA_CA_CERTS: options.caFile ?? process.env.NODE_EXTRA_CA_CERTS };
    const child = fork(new URL("./host.mjs", import.meta.url), [], {
      detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [], env,
    });
    child.once("error", reject);
    child.once("exit", () => reject(new TabError("Tab process exited during startup.")));
    child.once("message", reply => {
      child.disconnect();
      child.unref();
      resolve(reply);
    });
    child.send(options);
  });
}

export async function runDesignTab(args) {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(usage);
    return 0;
  }
  try {
    const options = parse(args);
    let reply = await request(options);
    if (options.action === "start" && (!reply || reply.expired)) reply = await launch(options);
    if (!reply) reply = { ok: options.action === "stop", message: "Design tab closed." };
    if (!reply.ok) throw new TabError(reply.message);
    process.stdout.write(reply.message + "\n");
    return 0;
  } catch (error) {
    // Never expose raw network, browser, argument, or filesystem diagnostics.
    const message = error instanceof TabError ? error.message : "Cannot reach design tab. Check the URL, CA and account.";
    process.stderr.write(message + "\n");
    return 1;
  }
}
