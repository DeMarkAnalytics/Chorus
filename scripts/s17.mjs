import { execFileSync } from "node:child_process"; import { ask, newProposal } from "./flow.mjs"; import { done, log } from "./lib.mjs";
const d = (a) => { execFileSync("bash", ["-c", `bash scripts/daemon.sh ${a} >logs/ctl.txt 2>&1 </dev/null`], { stdio: "ignore", timeout: 15000 }); return a; }; const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
await newProposal("B", "Z1");
const a = await ask("Author", "Z1", "proposal"); log("daemon stopped right after the request", d("stop")); await wait(2);
log("daemon started again", d("start")); await wait(8);
const b = await ask("Author", "Z1", "proposal"); log("same request after the restart", { same: a.reviewRequestUuid === b.reviewRequestUuid, turn: b.turnUuid }); await done();
