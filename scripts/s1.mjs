import { newProposal } from "./flow.mjs"; import { done } from "./lib.mjs";
await Promise.all([newProposal("A", "A1"), newProposal("B", "B1")]); await done();
