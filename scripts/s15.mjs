import { approve, ask, badges, markPassed, submitTask, verdict, verify } from "./flow.mjs"; import { as, done, log, rest, state } from "./lib.mjs";
const reading = (p) => rest("POST", "/api/agent-report/plan-limits", { credentialKind: "daemon", source: "claude_code", observedAt: new Date().toISOString(), windows: [{ window: "five_hour", usedPercent: p, resetsAt: new Date(Date.now() + 36e5).toISOString() }] }, state.keys.Quinn);
log("Quinn reports 97% of the five-hour limit", await reading(97));
await Promise.all([(async () => {
  await ask("Author", "L1", "proposal"); await verdict("Author", "L1", "proposal"); await badges("Author", "L1", "proposal"); await approve("Author", "L1");
  await submitTask("L1"); await ask("Author", "L1", "task"); await verdict("Author", "L1", "task"); await badges("Author", "L1", "task"); await markPassed("Author", "L1"); })(),
 (async () => {
  await ask("Coordinator", "M3", "proposal"); await verdict("Coordinator", "M3", "proposal"); await badges("Author", "M3", "proposal"); await approve("Coordinator", "M3");
  await submitTask("M3"); await ask("Coordinator", "M3", "task"); await verdict("Coordinator", "M3", "task"); await badges("Author", "M3", "task"); await verify("Coordinator", "M3");
  await ask("Coordinator", "M3", "idea"); await verdict("Coordinator", "M3", "idea"); await badges("Author", "M3", "idea"); })()]);
await done();
