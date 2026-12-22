// Converts one document in its own process, so areas run in parallel and share no renderer state.
import { readFile, writeFile } from "node:fs/promises";

import { ensureLibraryAssetKeys } from "@open-pencil/core/library";
import { setIdSession } from "@open-pencil/scene-graph";

import {
  createKitRevision,
  decodeRevision,
  encodeRevision,
  linkToKit,
  recordPublication,
  stabiliseLayerIds,
  stabiliseVariableIds,
} from "./kit.mjs";
import { layOut, readFig, readPen, writeFig } from "./openpencil.mjs";
import { assertKitInstances, PENCIL_ID, topLevel, verify } from "./verify.mjs";

/** Moves a note up until it covers no screen: Pencil draws notes with no height of their own. */
function placeNotes(graph, notes) {
  const noteIds = new Set(notes.map((note) => note.id));
  const items = topLevel(graph);
  const overlaps = (a, b) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  for (const note of items.filter((item) => noteIds.has(item.id))) {
    for (let hit; (hit = items.find((item) => item !== note && overlaps(note, item))); )
      graph.updateNode(note.id, { y: hit.y - note.height - 40 });
  }
}

async function convert(job) {
  setIdSession(job.session);
  const { graph, missing } = await readPen(job.document, job.assetRoot);
  if (job.kit) {
    stabiliseVariableIds(graph);
    ensureLibraryAssetKeys(graph);
  } else {
    linkToKit(graph, decodeRevision(await readFile(job.library, "utf8")), job.kitRootIds);
    assertKitInstances(graph, job.instanceIds, job.kitComponentNames);
    layOut(graph);
  }
  placeNotes(graph, job.notes);
  // The .pen reader names the page after the first component it meets.
  graph.updateNode(graph.getPages()[0].id, { name: job.title });
  for (const id of new Set([...job.itemIds, ...job.notes.map((note) => note.id)])) {
    const node = graph.getNode(id);
    graph.updateNode(id, { pluginData: [...node.pluginData, { ...PENCIL_ID, value: id }] });
  }
  if (job.kit) stabiliseLayerIds(graph);
  await writeFig(graph, job.output);
  let revisionId;
  if (job.kit) {
    // From the written file, because that is what the editor publishes the next version from.
    const written = await readFig(job.output);
    const revision = await createKitRevision(written, job.previousRevisionId);
    await writeFile(job.library, encodeRevision(revision));
    recordPublication(written, revision);
    await writeFig(written, job.output);
    revisionId = revision.manifest.revisionId;
  }
  return { ...(await verify(job)), missing, revisionId };
}

process.once("message", async (job) => {
  const started = Date.now();
  const reply = await convert(job).then(
    (result) => ({ result: { ...result, seconds: (Date.now() - started) / 1000 } }),
    (error) => ({ error: error.stack }),
  );
  process.send(reply, () => process.exit(0));
});
