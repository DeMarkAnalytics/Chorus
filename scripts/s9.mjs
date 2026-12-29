import { ask, badges, newProposal, verify } from "./flow.mjs"; import { done } from "./lib.mjs";
await Promise.all([(async () => { await badges("Author", "B1", "task"); await verify("Author", "B1"); await ask("Author", "B1", "idea"); })(),
 (async () => { await newProposal("B", "M1", true); await ask("Author", "M1", "proposal"); })()]);
await done();
