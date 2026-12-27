// Starts copy B while its Redis is unreachable and checks what reaches copy A
// once Redis is reachable again.
//
// 1. Copy A runs with the real Redis and an open /api/events stream.
// 2. Copy B starts with a Redis address where nothing listens. Its first
//    /api/health "ok" is recorded.
// 3. OLD ideas are created on B, then the script waits until they are more than
//    15 s old. Then BURST ideas are created on B as fast as possible.
// 4. A proxy starts on B's Redis address and forwards to the real Redis.
// 5. The script records which ideas arrive on A, and B's warnings.
//
// usage: node outage.mjs <worktree> <label>
// env:   as measure.mjs, plus REDIS_HOSTPORT (host:port of the real Redis)
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { A, B, PORT_A, PORT_B, firstOk, json, portOpen, prepareStream, startCopy, stopCopy, warnings } from "./lib.mjs";

const [worktree, label] = process.argv.slice(2);
const PROXY_PORT = 8773;
const OLD = 30;
const BURST = 560;
const CONCURRENCY = 8;

let copyA;
let copyB;
let stream;
let proxy;
const result = {};
try {
  for (const port of [PORT_A, PORT_B, PROXY_PORT]) {
    if (await portOpen(port)) throw new Error(`port ${port} is already in use`);
  }
  copyA = startCopy(worktree, "A", PORT_A, process.env.REDIS_URL);
  await firstOk(A, 120000);
  await sleep(3000);
  const prepared = await prepareStream(label);
  const { cookie, projectUuid } = prepared;
  stream = prepared.stream;

  copyB = startCopy(worktree, "B", PORT_B, `redis://127.0.0.1:${PROXY_PORT}`);
  const ok = await firstOk(B, 120000);
  const t0 = ok.at;
  result.spawnToFirstOkMs = t0 - copyB.spawnedAt;

  const create = async (title) => {
    const sent = Date.now() - t0;
    const { response, body } = await json(B, `/api/projects/${projectUuid}/ideas`, cookie, { title });
    return { title, sent, answered: Date.now() - t0, status: response.status, uuid: body?.data?.uuid ?? null };
  };

  const old = [];
  for (let index = 0; index < OLD; index++) old.push(await create(`old ${index}`));
  const lastOldAnswered = Math.max(...old.map((change) => change.answered));
  await sleep(Math.max(0, t0 + lastOldAnswered + 15500 - Date.now()));

  const burst = [];
  let next = 0;
  const burstStarted = Date.now() - t0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < BURST) {
      const index = next++;
      burst.push(await create(`burst ${index}`));
    }
  }));
  const burstEnded = Date.now() - t0;

  // Health once more while Redis is still unreachable.
  const health = await json(B, "/api/health");
  result.healthDuringOutage = { status: health.response.status, body: health.body?.status };

  proxy = spawn(process.execPath, [path.join(import.meta.dirname, "delay-proxy.mjs"), String(PROXY_PORT), process.env.REDIS_HOSTPORT, "0"], { stdio: "ignore" });
  const redisBack = Date.now() - t0;
  // ioredis retries at most every 5 s.
  await sleep(9000);

  const arrived = (change) => (change.uuid && stream.arrivals.has(change.uuid) ? stream.arrivals.get(change.uuid) - t0 : null);
  for (const change of [...old, ...burst]) change.arrived = arrived(change);
  const burstCreated = burst.filter((change) => change.uuid).sort((a, b) => a.answered - b.answered);
  const burstDelivered = burstCreated.filter((change) => change.arrived !== null);
  const burstLost = burstCreated.filter((change) => change.arrived === null);
  const arrivals = burstDelivered.map((change) => change.arrived);
  Object.assign(result, {
    oldCreated: old.filter((change) => change.uuid).length,
    oldDelivered: old.filter((change) => change.arrived !== null).length,
    oldAgeAtRedisBackMs: redisBack - lastOldAnswered,
    burstCreated: burstCreated.length,
    burstFailed: burst.length - burstCreated.length,
    burstTookMs: burstEnded - burstStarted,
    burstOldestAgeAtRedisBackMs: redisBack - burstStarted,
    burstDelivered: burstDelivered.length,
    burstLost: burstLost.length,
    // By answer time: the newest lost change and the oldest delivered one.
    newestLostAnsweredMs: burstLost.length ? Math.max(...burstLost.map((change) => change.answered)) : null,
    oldestDeliveredAnsweredMs: burstDelivered.length ? Math.min(...burstDelivered.map((change) => change.answered)) : null,
    redisBackMs: redisBack,
    firstArrivalMs: arrivals.length ? Math.min(...arrivals) : null,
    lastArrivalMs: arrivals.length ? Math.max(...arrivals) : null,
    warningsOfCopyB: Object.entries(Object.groupBy(warnings(copyB), ({ module, name, msg }) => `${module ?? ""}${name ? `/${name}` : ""}: ${msg}`))
      .map(([text, entries]) => ({ text, count: entries.length })),
  });
  console.log(JSON.stringify(result, null, 1));
} finally {
  stream?.close();
  proxy?.kill();
  const log = copyB?.lines ?? [];
  if (copyB) await stopCopy(copyB).catch(() => {});
  if (copyA) await stopCopy(copyA).catch(() => {});
  writeFileSync(path.join(import.meta.dirname, `result-${label}.json`), JSON.stringify({ result, logOfCopyB: log }, null, 1));
}
