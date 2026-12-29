import { approve, ask, badges, submitTask, verdict, verify } from "./flow.mjs"; import { done } from "./lib.mjs";
await Promise.all([(async () => { await ask("Author", "O1", "proposal"); await verdict("Author", "O1", "proposal"); await badges("Author", "O1", "proposal"); })(),
 (async () => { await ask("Coordinator", "M1", "task"); await verdict("Coordinator", "M1", "task"); await badges("Author", "M1", "task"); await verify("Coordinator", "M1"); await ask("Coordinator", "M1", "idea"); await verdict("Coordinator", "M1", "idea"); await badges("Author", "M1", "idea"); })()]);
await done();
