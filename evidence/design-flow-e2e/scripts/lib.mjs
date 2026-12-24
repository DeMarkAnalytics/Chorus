import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
export const WT = "/workspace/wt-chorus-design-flow-e2e";
const req = createRequire(WT + "/package.json");
export const base = process.env.E2E_BASE ?? "http://localhost:8791";
export const D = "/tmp/homer-e2e-ff018722";
export const pw = req(`${WT}/node_modules/.pnpm/playwright@1.66.0/node_modules/playwright`);
export const pg = req("pg");
export const bcrypt = req("bcryptjs");
const { Client } = await import(`${WT}/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js`);
const { StreamableHTTPClientTransport } = await import(`${WT}/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js`);
export const db = new pg.Client({ connectionString: "postgresql://postgres:postgres@172.17.0.1:55418/" + (process.env.E2E_DB ?? "postgres") });
await db.connect();
export const q = async (t, v) => (await db.query(t, v)).rows;
export const S = existsSync(`${D}/${process.env.E2E_STATE ?? "state"}.json`) ? JSON.parse(readFileSync(`${D}/${process.env.E2E_STATE ?? "state"}.json`, "utf8")) : {};
export const save = () => writeFileSync(`${D}/${process.env.E2E_STATE ?? "state"}.json`, JSON.stringify(S, null, 1));
// person over REST with a session cookie; agent over REST with its key
export async function rest(who, method, path, body) {
  const headers = { origin: base, "content-type": "application/json" };
  if (who?.cookie) headers.cookie = who.cookie; if (who?.key) headers.authorization = `Bearer ${who.key}`;
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ct = r.headers.get("content-type") ?? "";
  return { status: r.status, body: ct.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()), ct, set: r.headers.getSetCookie() };
}
export const ok = (r) => { if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body.data; };
export async function mcp(key) {
  const c = new Client({ name: "e2e", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(base + "/api/mcp"), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  return { c, tools: async () => (await c.listTools()).tools,
    call: async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }).catch((e) => ({ isError: true, content: [{ text: "THROWN " + e.message }] }));
      const text = r.content?.map((x) => x.text).join("\n") ?? ""; let json; try { json = JSON.parse(text); } catch {} return { err: !!r.isError, text, json }; } };
}
export async function login(name) {
  const r = await rest(null, "POST", "/api/auth/local/login", { companyUuid: S.company, identifier: name, password: "e2e-Passw0rd-throwaway" });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body)); return { cookie: r.set.map((x) => x.split(";")[0]).filter((x) => !x.endsWith("=")).join("; ") };
}
export async function browserFor(who, opts = {}) {
  const browser = await pw.chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, timezoneId: "America/Chicago", ...opts });
  await ctx.addCookies(who.cookie.split("; ").map((x) => { const i = x.indexOf("="); return { name: x.slice(0, i), value: x.slice(i + 1), url: base }; }));
  const page = await ctx.newPage(); page.on("pageerror", (e) => console.log("PAGEERROR", String(e).slice(0, 300)));
  return { browser, ctx, page };
}
export const log = (...a) => console.log(...a.map((x) => typeof x === "string" ? x : JSON.stringify(x)));
