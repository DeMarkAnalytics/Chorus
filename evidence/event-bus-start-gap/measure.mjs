// Measures the start gap of the Chorus event bus with two copies and one Redis.
//
// Copy A runs the whole time and has an open /api/events stream. For each run,
// copy B is started, /api/health on B is polled, and from its first "ok" on,
// ideas are created on B on a fixed schedule. The script records which of them
// arrive on A's stream and when.
//
// usage: node measure.mjs <worktree> <label> <runs> [redisUrlForB]
// env:   DATABASE_URL REDIS_URL NEXTAUTH_SECRET DEFAULT_USER DEFAULT_PASSWORD
//        SWC_NATIVE_BINDING_CACHE (see env.sh written by up.sh)
import { writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { A, B, PORT_A, PORT_B, firstOk, json, portOpen, prepareStream, startCopy, stopCopy, warnings } from "./lib.mjs";

const [worktree, label, runsArg, redisUrlForB] = process.argv.slice(2);
const RUNS = Number(runsArg ?? 3);
// Offsets (ms after the first "ok") at which a change is made on copy B.
const SCHEDULE = [
  ...Array.from({ length: 40 }, (_, i) => i * 50), // 0 .. 1950 ms, every 50 ms
  ...Array.from({ length: 52 }, (_, i) => 2000 + i * 250), // 2 .. 14.75 s, every 250 ms
];
const SETTLE_MS = 2500;

function redisLog(copy, t0) {
  // Production logs are pino JSON lines; `time` is the server's own clock (same host).
  const out = {};
  for (const { text } of copy.lines) {
    if (!text.startsWith("{")) continue;
    try {
      const entry = JSON.parse(text);
      if (entry.module === "redis" && entry.msg === "Connected" && out[entry.name] === undefined) {
        out[entry.name] = entry.time - t0;
      }
    } catch {}
  }
  return out;
}

const results = [];
let copyA;
let copyB;
let stream;
try {
  if ((await portOpen(PORT_A)) || (await portOpen(PORT_B))) throw new Error("port 8771 or 8772 is already in use");
  copyA = startCopy(worktree, "A", PORT_A, process.env.REDIS_URL);
  await firstOk(A, 120000);
  await sleep(3000);
  const prepared = await prepareStream(label);
  const { cookie, projectUuid } = prepared;
  stream = prepared.stream;

  for (let run = 1; run <= RUNS; run++) {
    copyB = startCopy(worktree, "B", PORT_B, redisUrlForB ?? process.env.REDIS_URL);
    const ok = await firstOk(B, 120000);
    const t0 = ok.at;
    const changes = await Promise.all(SCHEDULE.map(async (offset, index) => {
      await sleep(Math.max(0, t0 + offset - Date.now()));
      const sentAt = Date.now();
      try {
        const { response, body } = await json(B, `/api/projects/${projectUuid}/ideas`, cookie, {
          title: `run ${run} change ${index}`,
        });
        return { index, sent: sentAt - t0, answered: Date.now() - t0, status: response.status, uuid: body?.data?.uuid ?? null };
      } catch (error) {
        return { index, sent: sentAt - t0, answered: Date.now() - t0, status: 0, uuid: null, error: String(error.message) };
      }
    }));
    await sleep(SETTLE_MS);
    for (const change of changes) {
      const arrivedAt = change.uuid ? stream.arrivals.get(change.uuid) : undefined;
      change.arrived = arrivedAt === undefined ? null : arrivedAt - t0;
    }
    const created = changes.filter((change) => change.uuid);
    const delivered = created.filter((change) => change.arrived !== null);
    const lost = created.filter((change) => change.arrived === null);
    const firstDelivered = delivered.length ? delivered.reduce((a, b) => (a.sent <= b.sent ? a : b)) : null;
    const lastLost = lost.length ? lost.reduce((a, b) => (a.answered >= b.answered ? a : b)) : null;
    const summary = {
      run,
      spawnToFirstOkMs: t0 - copyB.spawnedAt,
      healthAttempts: ok.attempts,
      redisConnectedMsAfterOk: redisLog(copyB, t0),
      changesMade: created.length,
      changesFailed: changes.length - created.length,
      delivered: delivered.length,
      lost: lost.length,
      firstChange: changes[0],
      firstDelivered,
      lastLost,
      // Time from the first "ok" until the first change that reached the other copy was answered by B.
      gapMs: lost.length === 0 ? 0 : firstDelivered ? firstDelivered.answered : null,
      warningsOfCopyB: warnings(copyB).map(({ module, name, msg }) => `${module ?? ""}${name ? `/${name}` : ""}: ${msg}`),
    };
    results.push({ summary, changes, logOfCopyB: copyB.lines });
    console.log(JSON.stringify(summary));
    await stopCopy(copyB);
    copyB = null;
    await sleep(1500);
  }
} finally {
  stream?.close();
  if (copyB) await stopCopy(copyB).catch(() => {});
  if (copyA) await stopCopy(copyA).catch(() => {});
  writeFileSync(path.join(import.meta.dirname, `result-${label}.json`), JSON.stringify(results, null, 1));
}
