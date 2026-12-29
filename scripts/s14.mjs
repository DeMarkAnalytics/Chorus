import { ask, badges, verdict } from "./flow.mjs"; import { done, log, rest, state } from "./lib.mjs";
log("O1 task status", (await rest("GET", `/api/tasks/${state.items.O1.task}`)).status); await ask("Author", "O1", "idea"); await verdict("Author", "O1", "idea"); await badges("Author", "O1", "idea"); await done();
