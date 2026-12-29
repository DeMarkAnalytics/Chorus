import { approve, ask, badges, newProposal, submitTask, verdict } from "./flow.mjs"; import { done, state } from "./lib.mjs";
const req = "42f197fe-74d0-4098-9f7d-405bb24d8dab";
await Promise.all([(async () => { await ask("Author", "A1", "idea", 2); await verdict("Author", "A1", "idea"); await badges("Author", "A1", "idea"); })(),
 (async () => { await verdict("Quinn", "M1", "proposal", "PASS", { reviewRequestUuid: req }); await approve("Coordinator", "M1"); await submitTask("M1"); })(),
 newProposal("B", "O1"), newProposal("B", "M2", true)]);
await done();
