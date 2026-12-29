// The proposal changes, so the request of the old version is replaced.
import { ask, badges, submitTask } from "./flow.mjs"; import { as, done, state } from "./lib.mjs";
await Promise.all([ (async () => { await badges("Author", "A1", "proposal"); await submitTask("A1"); })(),
 (async () => { await ask("Author", "B1", "proposal"); })() ]);
await done();
