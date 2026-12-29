import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
export const W = "/tmp/riker-c3a2d267", URL_ = "http://localhost:8693";
const { ChorusClient } = await import("<checkout>/cli/chorus-client.mjs");
const S = `${W}/state.json`;
export const state = existsSync(S) ? JSON.parse(readFileSync(S, "utf8")) : {};
export const save = () => writeFileSync(S, JSON.stringify(state, null, 1), { mode: 0o600 });
export const log = (step, data) => { const l = JSON.stringify({ at: new Date().toISOString(), step, data }); appendFileSync(`${W}/logs/flow.jsonl`, l + "\n"); console.log(step, "→", typeof data === "string" ? data.slice(0, 700) : JSON.stringify(data)?.slice(0, 700)); };
export async function login() {
  const r = await fetch(`${URL_}/api/auth/default-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "demo@example.com", password: "demo-pass-1" }) });
  if (!r.ok) throw new Error(`login ${r.status} ${await r.text()}`);
  state.cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "); save();
}
export async function rest(method, path, body, key) {
  const r = await fetch(URL_ + path, { method, headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : { cookie: state.cookie }) }, ...(body && { body: JSON.stringify(body) }) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${t.slice(0, 500)}`);
  return j.data ?? j;
}
const clients = {};
export async function as(agent, tool, args) {
  clients[agent] ??= new ChorusClient({ url: URL_, apiKey: state.keys[agent] });
  return clients[agent].callTool(tool, args);
}
export const done = () => Promise.all(Object.values(clients).map((c) => c.disconnect()));
export const step = async (name, p) => { try { const v = await p; log(name, v); return v; } catch (e) { log(name, `ERROR ${e.message}`); return { error: e.message }; } };
