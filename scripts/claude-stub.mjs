#!/usr/bin/env node
// Stands in for `claude`: saves the wake prompt, then ends the turn. A sub-agent does the review from that prompt.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const id = process.argv[process.argv.indexOf("--session-id") + 1] || "resumed";
const out = (o) => process.stdout.write(JSON.stringify({ session_id: id, ...o }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.type !== "user") continue;
  const file = `${process.env.STUB_WAKES}/${Date.now()}.txt`;
  writeFileSync(file, frame.message.content);
  out({ type: "system", subtype: "init", tools: [], cwd: process.cwd() });
  out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Saved the wake prompt." }] } });
  out({ type: "result", subtype: "success", is_error: false, result: "Saved the wake prompt." });
  break;
}
