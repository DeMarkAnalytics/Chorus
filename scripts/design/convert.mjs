#!/usr/bin/env node
// Converts docs/design.pen into one OpenPencil .fig per area plus the UI Kit. See README.md.
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  areaDocument,
  assertOnlyModeThemes,
  convertNotes,
  defaultTheme,
  KIT_AREA,
  repairLayout,
  splitByArea,
  unnamedIcons,
  walk,
} from "./lib/pen.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Settles once the process is gone, so it writes nothing afterwards. A failure stops every process that shares `stop`. */
function runDocument(job, stop) {
  return new Promise((done, fail) => {
    const child = fork(join(here, "lib/document.mjs"), {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
      signal: stop.signal,
      killSignal: "SIGKILL",
    });
    let reply;
    child.once("message", (message) => {
      reply = message;
      if (reply.error) stop.abort(new Error(`${job.title}: ${reply.error}`));
    });
    child.on("error", (error) => {
      stop.abort(error);
      if (child.pid === undefined) fail(error);
    });
    // Not "exit": that one can come before the last message.
    child.once("close", (code, signal) => {
      if (reply?.result) done(reply.result);
      else fail(new Error(`${job.title}: the conversion process stopped (exit ${code ?? signal})`));
    });
    child.send(job);
  });
}

/** After a failure no further job starts, and the first error is thrown once every process is gone. */
async function runDocuments(jobs, limit) {
  const stop = new AbortController();
  const results = [];
  const queue = [...jobs.entries()];
  const worker = async () => {
    for (let next; !stop.signal.aborted && (next = queue.shift()); )
      results[next[0]] = await runDocument(next[1], stop).catch((error) => stop.abort(error));
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  stop.signal.throwIfAborted();
  return results;
}

/** What a document can be missing. "characters" are the ones no font draws, the symbol font included. */
const GAP_KINDS = ["images", "icons", "fonts", "characters"];

/** Gaps nobody accepted in the map mean a download failed, and the output would be missing content. */
function assertKnownGaps(documents, known = {}) {
  const unexpected = documents.flatMap(({ title, missing }) =>
    GAP_KINDS.flatMap((kind) =>
      missing[kind].filter((name) => !known[kind]?.includes(name)).map((name) => `${title}: ${kind} ${name}`),
    ),
  );
  if (unexpected.length > 0)
    throw new Error(`Could not load these, and the map does not list them as known gaps:\n- ${unexpected.join("\n- ")}`);
}

export async function convertDesign({ pen, map: mapPath, out, previousRevisionId = null, jobs }) {
  const started = Date.now();
  const penBytes = await readFile(pen);
  const doc = JSON.parse(penBytes.toString("utf8"));
  const map = JSON.parse(await readFile(mapPath, "utf8"));
  const { areas, stale } = splitByArea(doc, map);
  assertOnlyModeThemes([...areas.values()].flat());
  await mkdir(out, { recursive: true });
  // Written last. upload.mjs needs it, so files from a run that failed can't be uploaded.
  const mappingPath = join(out, "mapping.json");
  await rm(mappingPath, { force: true });

  const kitNodes = areas.get(KIT_AREA) ?? [];
  const components = repairLayout(kitNodes.filter((node) => node.reusable));
  const library = join(out, `${KIT_AREA}.library.json`);
  const toJob = ([area, source], index) => {
    const { nodes, notes } = convertNotes(repairLayout(source));
    const kit = area === KIT_AREA;
    return {
      area,
      title: map.areas[area],
      kit,
      library,
      previousRevisionId,
      notes,
      document: areaDocument(doc, nodes, kit ? [] : components),
      variables: doc.variables ?? {},
      defaultTheme: defaultTheme(doc),
      assetRoot: dirname(resolve(pen)),
      output: join(out, `${area}.fig`),
      session: 1000 + index,
      itemIds: source.map((node) => node.id),
      kitRootIds: components.map((node) => node.id),
      kitComponentNames: components.map((node) => node.name),
      instanceIds: [...walk(source, { overrides: false })].filter((layer) => layer.ref).map((layer) => layer.id),
      unnamedIcons: unnamedIcons(source),
    };
  };
  const all = [...areas].map(toJob);
  const kitJob = all.find((job) => job.kit);
  if (!kitJob) throw new Error("Nothing in the map goes to the UI Kit");
  // The kit goes first: the areas are linked to the exact revision it will be published as.
  const [kitResult] = await runDocuments([kitJob], 1);
  const areaJobs = all.filter((job) => !job.kit);
  const areaResults = await runDocuments(areaJobs, jobs ?? Math.max(1, Math.min(5, availableParallelism() - 1)));

  const documents = [kitJob, ...areaJobs].map((job, index) => ({
    area: job.area,
    title: job.title,
    file: basename(job.output),
    notes: job.notes.length,
    unnamedIcons: job.unnamedIcons,
    ...[kitResult, ...areaResults][index],
  }));
  assertKnownGaps(documents, map.knownGaps);
  if (sha256(await readFile(pen)) !== sha256(penBytes)) throw new Error(`${pen} changed during the conversion`);

  const names = new Map(doc.children.map((node) => [node.id, node.name]));
  const mapping = {
    source: { file: basename(pen), sha256: sha256(penBytes) },
    library: { file: basename(library), revisionId: kitResult.revisionId, previousRevisionId },
    documents: documents.map((document) => ({ ...document, frames: undefined })),
    frames: Object.fromEntries(
      documents.flatMap(({ area, frames }) =>
        Object.entries(frames).map(([id, frameId]) => [id, { name: names.get(id), area, frameId }]),
      ),
    ),
  };
  await writeFile(mappingPath, `${JSON.stringify(mapping, null, 2)}\n`);
  return { mapping, stale, seconds: (Date.now() - started) / 1000 };
}

async function main() {
  const { values } = parseArgs({
    options: {
      pen: { type: "string", default: join(here, "../../docs/design.pen") },
      map: { type: "string", default: join(here, "frame-map.json") },
      out: { type: "string" },
      "previous-revision": { type: "string" },
      jobs: { type: "string" },
    },
  });
  if (!values.out) throw new Error("Say where to write the files: --out <folder>");
  const jobs = values.jobs === undefined ? undefined : Number(values.jobs);
  if (jobs !== undefined && !(Number.isInteger(jobs) && jobs > 0)) throw new Error("--jobs takes a whole number above 0");
  const { mapping, stale, seconds } = await convertDesign({
    pen: values.pen,
    map: values.map,
    out: values.out,
    previousRevisionId: values["previous-revision"] ?? null,
    jobs,
  });
  for (const d of mapping.documents)
    console.log(
      `${d.file}: ${d.layers} layers, ${d.variables} variables, ${d.variableReferences} references, ` +
        `${d.kitInstances} kit instances, ${d.notes} notes, ${d.seconds.toFixed(1)}s`,
    );
  const gaps = mapping.documents.flatMap((d) => [
    ...d.unnamedIcons.map((id) => `${d.file}: icon ${id} has no name`),
    ...GAP_KINDS.flatMap((kind) => d.missing[kind].map((name) => `${d.file}: ${kind} ${name}`)),
  ]);
  if (gaps.length > 0) console.log(`\nGaps already in the design file (${gaps.length}):\n- ${gaps.join("\n- ")}`);
  if (stale.length > 0) console.log(`\nIn the map but no longer in the design file: ${stale.join(", ")}`);
  console.log(`\nKit revision ${mapping.library.revisionId}\nWrote ${values.out} in ${seconds.toFixed(1)}s`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
