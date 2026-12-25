// Starts and removes the throwaway stack, and creates its accounts through the public APIs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import bcrypt from "bcryptjs";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const renderer = JSON.parse(readFileSync(join(repo, "packages/openpencil-render/package.json"), "utf8"));
const composeFile = fileURLToPath(new URL("compose.yml", import.meta.url));

// `down` deletes by this name, so it always starts with a prefix nothing else uses.
const suffix = process.env.E2E_SUFFIX ?? "";
assert(/^[a-z0-9-]*$/.test(suffix), "E2E_SUFFIX takes lowercase letters, digits and hyphens.");
export const project = "chorus-openpencil-e2e" + (suffix && "-" + suffix);
// Only these files hold secrets. `down` deletes the directory.
export const workDir = join(process.env.HOME, ".cache", project);
export const caFile = join(workDir, "ca.pem");
const stateFile = join(workDir, "state.json");
export const readState = () => JSON.parse(readFileSync(stateFile, "utf8"));
const secretFile = (name, text) => {
  const path = join(workDir, name);
  writeFileSync(path, text, { mode: 0o600 });
  return path;
};

export async function until(label, check, seconds = 60, every = 500) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { last = error; }
    await sleep(every);
  }
  throw new Error(`Timed out: ${label}${last ? ` (${last.message})` : ""}`);
}

export async function http(url, { method = "GET", body, headers = {}, ...rest } = {}) {
  const response = await fetch(url, {
    method, signal: AbortSignal.timeout(60_000), ...rest,
    headers: { ...(body && { "Content-Type": "application/json" }), ...headers },
    body: body && JSON.stringify(body),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json;
  try { json = JSON.parse(bytes.toString("utf8")); } catch { /* Not JSON. */ }
  const cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  return { status: response.status, bytes, json, cookie };
}

export async function ok(url, options) {
  const result = await http(url, options);
  assert(result.status < 300, `${options?.method ?? "GET"} ${new URL(url).pathname} returned ${result.status}`);
  return result;
}

export function compose(env, ...args) {
  return exec("docker", ["compose", "-p", project, "-f", composeFile, ...args],
    { env: { ...process.env, ...env }, maxBuffer: 1 << 26 });
}

async function certificates(host) {
  const run = (...args) => exec("openssl", args, { cwd: workDir });
  const names = /^[\d.]+$/.test(host) ? `IP:${host}` : `DNS:${host}`;
  await run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=Throwaway E2E authority",
    "-addext", "keyUsage=critical,keyCertSign", "-keyout", "ca.key", "-out", "ca.pem");
  await run("req", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${host}`, "-keyout", "tls.key", "-out", "tls.csr");
  secretFile("tls.ext", `subjectAltName=${names}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`);
  await run("x509", "-req", "-in", "tls.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-days", "2",
    "-extfile", "tls.ext", "-out", "tls.pem");
  const read = name => readFileSync(join(workDir, name), "utf8");
  return { E2E_CA_PEM: read("ca.pem"), E2E_CERT_PEM: read("tls.pem"), E2E_KEY_PEM: read("tls.key") };
}

// Not loopback. Chrome counts a loopback page as secure, so OpenPencil's service worker answers
// the embedded preview, with the editor's page, which can't be framed.
async function bridgeAddress() {
  assert(process.platform === "linux", "Set E2E_HOST to an address of this machine, not a loopback one.");
  const { stdout } = await exec("docker", ["network", "inspect", "bridge", "-f", "{{range .IPAM.Config}}{{println .Gateway}}{{end}}"]);
  const address = stdout.split("\n").find(line => /^[\d.]+$/.test(line));
  assert(address, "Docker's bridge has no address. Set E2E_HOST to an address of this machine, not a loopback one.");
  return address;
}

// Writes the addresses, certificates and secrets, then starts every container.
export async function start() {
  assert(!existsSync(workDir), `${workDir} exists. Run down first.`);
  const host = process.env.E2E_HOST ?? await bridgeAddress();
  const image = process.env.CHORUS_IMAGE ?? "chorus-openpencil-e2e:local";
  if (!process.env.CHORUS_IMAGE) {
    console.log("Building the Chorus image (several minutes). Set CHORUS_IMAGE to reuse one.");
    await exec("docker", ["build", "--target", "production", "-t", image, repo], { maxBuffer: 1 << 28 });
  }
  mkdirSync(join(process.env.HOME, ".cache"), { recursive: true });
  mkdirSync(workDir, { mode: 0o700 });
  const port = Number(process.env.E2E_PORT ?? 18840);
  const rootPassword = randomBytes(18).toString("hex");
  const env = {
    E2E_PROJECT: project, E2E_HOST: host, CHORUS_IMAGE: image,
    OPENPENCIL_VERSION: process.env.OPENPENCIL_VERSION ?? renderer.dependencies["@open-pencil/core"],
    E2E_CLOUD_PORT: String(port), E2E_STORAGE_PORT: String(port + 1),
    E2E_CHORUS_PORT: String(port + 2), E2E_MAIL_PORT: String(port + 3),
    E2E_SECRET: randomBytes(32).toString("hex"), E2E_CREDENTIALS_KEY: randomBytes(32).toString("base64"),
    E2E_ROOT_HASH: await bcrypt.hash(rootPassword, 10),
    ...await certificates(host),
  };
  const state = {
    env, rootPassword,
    cloud: `https://${host}:${port}`, chorus: `http://${host}:${port + 2}`, mail: `http://${host}:${port + 3}`,
  };
  secretFile("state.json", JSON.stringify(state));
  await compose(env, "up", "-d", "--quiet-pull");
}

async function cloudAccount({ cloud, mail }, key, name) {
  const email = `${key}@e2e.test`, password = randomBytes(18).toString("hex");
  const headers = { Origin: cloud };
  await ok(cloud + "/api/auth/sign-up/email", { method: "POST", headers, body: { email, password, name, callbackURL: cloud } });
  const link = await until("verification mail", async () => {
    const { json } = await ok(`${mail}/api/v1/search?query=${encodeURIComponent("to:" + email)}`);
    if (!json.messages.length) return null;
    const message = await ok(`${mail}/api/v1/message/${json.messages[0].ID}`);
    return message.json.Text.match(/https:\/\/\S+verify-email\S+/)?.[0];
  });
  await http(link, { redirect: "manual" });
  const login = await ok(cloud + "/api/auth/sign-in/email", { method: "POST", headers, body: { email, password } });
  headers.Cookie = login.cookie;
  const token = await ok(cloud + "/api/account/tokens/create", {
    method: "POST", headers, body: { name: "e2e", expiresInDays: 1, access: "write" },
  });
  return { email, headers, passwordFile: secretFile(`${key}.password`, password), token: token.json.token };
}

// Two OpenPencil accounts in one shared workspace.
async function cloudAccounts(state) {
  await until("OpenPencil", async () => (await http(state.cloud + "/api/auth/get-session")).status === 200);
  const [person, designer] = await Promise.all([
    cloudAccount(state, "person", "Person"), cloudAccount(state, "designer", "Designer agent"),
  ]);
  const { workspace } = (await ok(state.cloud + "/api/workspaces", {
    method: "POST", headers: person.headers, body: { name: "Shared designs" },
  })).json;
  const { invitation, acceptanceURL } = (await ok(`${state.cloud}/api/workspaces/${workspace.id}/invitations`, {
    method: "POST", headers: person.headers, body: { email: designer.email, role: "editor" },
  })).json;
  await ok(`${state.cloud}/api/invitations/${invitation.id}/accept`, {
    method: "POST", headers: designer.headers, body: { token: new URL(acceptanceURL).hash.slice(1) },
  });
  return { person, designer, workspaceId: workspace.id };
}

// A Chorus sign-in lasts an hour, so every check starts its own.
export const signIn = async (chorus, login) =>
  (await ok(chorus + "/api/auth/local/login", { method: "POST", body: login })).cookie;

async function chorusAccounts({ chorus, rootPassword }) {
  await until("Chorus", async () => (await http(chorus + "/api/health")).status === 200, 120);
  const post = async (path, body, cookie) =>
    ok(chorus + path, { method: "POST", body, headers: cookie ? { Cookie: cookie } : {} });
  const root = await post("/api/admin/login", { email: "root@e2e.test", password: rootPassword });
  const { company, credentialLink } = (await post("/api/admin/companies/local", {
    name: "OpenPencil E2E", initialAdmin: { username: "person", email: "person@e2e.test" },
  }, root.cookie)).json.data;
  const password = randomBytes(18).toString("hex");
  await post("/api/auth/local/accept", { token: new URL(credentialLink.url, chorus).searchParams.get("token"), password });
  const login = { companyUuid: company.uuid, identifier: "person", password };
  const cookie = await signIn(chorus, login);

  const agent = async (name, roles, permissions = []) => {
    const { uuid } = (await post("/api/agents", { name, roles, permissions }, cookie)).json.data;
    const { key } = (await post("/api/api-keys", { agentUuid: uuid }, cookie)).json.data;
    return { name, uuid, key };
  };
  const [designer, planner, builder, project] = await Promise.all([
    agent("Designer", ["designer_agent"]),
    agent("Planner", ["pm_agent"]),
    agent("Builder", ["developer_agent"], ["design:read"]),
    post("/api/projects", { name: "OpenPencil check" }, cookie).then(result => result.json.data.uuid),
  ]);
  return { person: { login }, designer, planner, builder, project };
}

export async function accounts() {
  const state = readState();
  const [cloudUsers, chorusUsers] = await Promise.all([cloudAccounts(state), chorusAccounts(state)]);
  secretFile("state.json", JSON.stringify({ ...state, cloudUsers, chorusUsers }));
}

export async function remove() {
  // By name alone, so a start that failed halfway can still be removed. The working directory
  // keeps Compose from reading the repository's own file.
  await exec("docker", ["compose", "-p", project, "down", "--volumes", "--remove-orphans"], { cwd: tmpdir() });
  rmSync(workDir, { recursive: true, force: true });
}
