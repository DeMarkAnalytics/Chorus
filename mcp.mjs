// Usage: node mcp.mjs <Opener|Helper> <tool> '<json args>'
import { readFileSync } from "node:fs";
const SDK = "/workspace/wt-chorus-question-checkpoint/node_modules/@modelcontextprotocol/sdk/dist/esm/client";
const { Client } = await import(`${SDK}/index.js`);
const { StreamableHTTPClientTransport } = await import(`${SDK}/streamableHttp.js`);
const [who, tool, args = "{}"] = process.argv.slice(2);
const key = readFileSync(`${process.env.HOME}/.config/homer-qcheck/${who}.key`, "utf8").trim();
const t = new StreamableHTTPClientTransport(new URL("http://172.17.0.1:8651/api/mcp"), { requestInit: { headers: { Authorization: `Bearer ${key}` } } });
const c = new Client({ name: "e2e-790220f4", version: "0.0.1" });
await c.connect(t);
const r = await c.callTool({ name: tool, arguments: JSON.parse(args) });
const text = (r.content ?? []).map((x) => x.text).join("\n");
console.log(JSON.stringify({ isError: !!r.isError, text }));
await c.close();
