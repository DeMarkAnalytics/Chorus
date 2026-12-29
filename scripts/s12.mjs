import { submitTask, markPassed } from "./flow.mjs"; import { done } from "./lib.mjs"; await submitTask("O1"); await markPassed("Author", "O1"); await done();
