// Three throwaway HTTPS servers on loopback. Each answers GET / and a minimal MCP endpoint at POST /mcp.
import https from "node:https";
import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const ports = {};
const servers = [["s1", "chorus-self-signed"], ["s2", "openpencil-ca2"], ["s3", "chorus-ca3"]];
let left = servers.length;
for (const [id, name] of servers) {
  const server = https.createServer({ key: readFileSync(join(dir, id + ".key")), cert: readFileSync(join(dir, id + ".crt")) }, (req, res) => {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => {
      let rpc; try { rpc = JSON.parse(body); } catch { rpc = null; }
      appendFileSync(join(dir, "hits.log"), `${id} ${req.method} ${req.url} ${rpc?.method ?? "-"} ua=${(req.headers["user-agent"] ?? "").slice(0, 40)}\n`);
      if (req.method === "GET" && req.url === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end(`<title>${name}</title>reached ${name}`); }
      if (req.method === "POST" && req.url === "/mcp" && rpc) {
        const reply = result => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })); };
        if (rpc.method === "initialize") return reply({ protocolVersion: rpc.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name, version: "0" } });
        if (rpc.method === "tools/list") return reply({ tools: [] });
        if (rpc.method === "ping") return reply({});
        if (rpc.id === undefined) { res.writeHead(202); return res.end(); }
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Method not found" } }));
      }
      res.writeHead(req.method === "GET" ? 405 : 404); res.end();
    });
  });
  server.listen(0, "127.0.0.1", () => {
    ports[id] = server.address().port;
    if (!--left) { writeFileSync(join(dir, "ports.json"), JSON.stringify(ports)); console.log(JSON.stringify(ports)); }
  });
}
