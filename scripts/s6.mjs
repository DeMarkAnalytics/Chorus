import { ask, badges, submitTask, verdict } from "./flow.mjs"; import { as, done, log, rest, state, step } from "./lib.mjs";
const [a, b] = [state.items.A1, state.items.B1];
await Promise.all([(async () => {
  await badges("Author", "A1", "task");
  await submitTask("A1"); await ask("Author", "A1", "task", 2); await verdict("Author", "A1", "task"); await badges("Author", "A1", "task");
  const t = await as("Author", "chorus_get_task", { taskUuid: a.task }); await as("Author", "chorus_mark_acceptance_criteria", { taskUuid: a.task, criteria: t.acceptanceCriteriaItems.map(({ uuid }) => ({ uuid, status: "passed" })) });
})()]);
await done();
