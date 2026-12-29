// node call.mjs <Author|Coordinator|Quinn> <tool> '<json arguments>'   (or @file for the arguments)
import { readFileSync } from "node:fs"; import { as, done, log } from "./lib.mjs";
const [who, tool, raw = "{}"] = process.argv.slice(2);
const args = JSON.parse(raw.startsWith("@") ? readFileSync(raw.slice(1), "utf8") : raw);
const l = console.log; console.log = () => {};
let v; try { v = await as(who, tool, args); } catch (e) { v = `ERROR ${e.message}`; process.exitCode = 1; }
if (/request_review|add_comment|approve|verify/.test(tool)) log(`agent call ${who} ${tool} ${args.targetType ?? ""}`, { args, v });
console.log = l; console.log(typeof v === "string" ? v : JSON.stringify(v, null, 1)); await done();
