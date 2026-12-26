#!/usr/bin/env node
// Stand-in for the `claude` program in the end-to-end check. It speaks the same
// stream-json frames, keeps a transcript file per conversation (so the daemon
// resumes instead of starting a new one), and can be told to crash through
// /tmp/pwake-e2e/mode ("crash" or "ok").
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { transcriptPath } from "/home/dev/worktrees/pending-wake-page/cli/claude-spawner.mjs";

const ROOT = "/tmp/pwake-e2e";
const argv = process.argv.slice(2);
const log = (o) => appendFileSync(`${ROOT}/logs/agent.jsonl`, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...o }) + "\n");
if (argv.includes("--version")) { console.log("2.1.283 (Claude Code)"); process.exit(0); }
const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const resume = at("--resume");
const sessionId = resume ?? at("--session-id");
const mode = existsSync(`${ROOT}/mode`) ? readFileSync(`${ROOT}/mode`, "utf8").trim() : "ok";
const file = transcriptPath(sessionId, process.cwd());
const turnsBefore = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l.includes('"type":"user"')).length : 0;
log({ event: "start", how: resume ? "--resume" : "--session-id", sessionId, mode, turnsBefore, cwd: process.cwd() });

let buf = "";
let done = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    if (!line.trim() || done) continue;
    let frame; try { frame = JSON.parse(line); } catch { continue; }
    if (frame.type !== "user") continue;
    done = true;
    const content = frame.message?.content;
    const text = typeof content === "string" ? content : (content ?? []).map((p) => p.text ?? "").join("");
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify({ type: "user", sessionId, message: { role: "user", content: text } }) + "\n");
    log({ event: "prompt", sessionId, turn: turnsBefore + 1, promptStart: text.slice(0, 160) });
    const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
    out({ type: "system", subtype: "init", cwd: process.cwd(), session_id: sessionId, model: "stand-in", permissionMode: "default" });
    if (mode === "crash") {
      log({ event: "crash", sessionId, turn: turnsBefore + 1 });
      process.stderr.write("stand-in agent: stopped in the middle of the turn (end-to-end check)\n");
      process.exit(1);
    }
    const reply = `Turn ${turnsBefore + 1} of conversation ${sessionId}: continued.`;
    appendFileSync(file, JSON.stringify({ type: "assistant", sessionId, message: { role: "assistant", content: [{ type: "text", text: reply }] } }) + "\n");
    out({ type: "assistant", message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: "stand-in", content: [{ type: "text", text: reply }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }, session_id: sessionId });
    out({ type: "result", subtype: "success", is_error: false, duration_ms: 5, num_turns: 1, result: reply, session_id: sessionId, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 } });
    log({ event: "finished", sessionId, turn: turnsBefore + 1 });
  }
});
process.stdin.on("end", () => process.exit(0));
