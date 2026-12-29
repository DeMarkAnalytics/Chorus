import { ask, badges, newProposal, verdict } from "./flow.mjs"; import { done } from "./lib.mjs";
await Promise.all([(async () => { await ask("Author", "O1", "task"); await verdict("Author", "O1", "task"); await badges("Author", "O1", "task"); })(), newProposal("B", "L1"), newProposal("B", "M3", true)]); await done();
