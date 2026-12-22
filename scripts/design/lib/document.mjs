// Converts one document in its own process, so areas run in parallel and share no renderer state.
import { readFile, writeFile } from "node:fs/promises";

import { ensureLibraryAssetKeys } from "@open-pencil/core/library";
import { setIdSession } from "@open-pencil/scene-graph";
import { parseColor } from "@open-pencil/scene-graph/color";

import {
  createKitRevision,
  decodeRevision,
  encodeRevision,
  KIT_LIBRARY,
  linkToKit,
  recordPublication,
  stabiliseVariableIds,
} from "./kit.mjs";
import { layOut, readFig, readPen, writeFig } from "./openpencil.mjs";
import { assertNotesKept, resolveVariable } from "./pen.mjs";

const PENCIL_ID = { pluginId: "chorus-design", key: "pencil-id" };
const pencilId = (node) =>
  node.pluginData.find((e) => e.pluginId === PENCIL_ID.pluginId && e.key === PENCIL_ID.key)?.value;

const topLevel = (graph) => graph.getPages().flatMap((page) => graph.getChildren(page.id));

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

function assertColors(graph, original, theme) {
  const raw = (name, mode) => {
    const value = resolveVariable(original[name], { ...theme, Mode: mode });
    return typeof value === "string" && value.startsWith("$") ? raw(value.slice(1), mode) : value;
  };
  const collections = [...graph.variableCollections.values()];
  const modes = collections.flatMap((c) => c.modes.map((m) => m.name));
  if (collections.length !== 1 || modes.join() !== "Light,Dark")
    throw new Error(`Expected one variable collection with Light and Dark; got modes ${modes.join(", ")}`);
  const variables = new Map([...graph.variables.values()].map((v) => [v.name, v]));
  const wrong = [];
  for (const name of Object.keys(original)) {
    for (const mode of collections[0].modes) {
      let variable = variables.get(name);
      while (variable?.valuesByMode[mode.modeId]?.aliasId)
        variable = graph.variables.get(variable.valuesByMode[mode.modeId].aliasId);
      const actual = variable?.valuesByMode[mode.modeId];
      const expected = original[name].type === "color" ? parseColor(raw(name, mode.name)) : raw(name, mode.name);
      const same =
        typeof expected === "object"
          ? actual && ["r", "g", "b", "a"].every((c) => Math.abs(actual[c] - expected[c]) < 1e-6)
          : actual === expected;
      if (!same) wrong.push(`${name} in ${mode.name}`);
    }
  }
  if (wrong.length > 0) throw new Error(`Variables changed value: ${wrong.join(", ")}`);
}

const usesKit = (graph, node) => {
  const component = node.type === "INSTANCE" ? graph.getNode(node.componentId) : undefined;
  const parent = component && graph.getNode(component.parentId);
  const source = parent?.type === "COMPONENT_SET" ? parent.librarySource : component?.librarySource;
  return source?.identity.libraryId === KIT_LIBRARY.libraryId;
};

/** Reads the written file back and checks it against what went in. */
async function verify(job) {
  const graph = await readFig(job.output);
  // Icon components have a page of their own and never were frames in the design file.
  const items = topLevel(graph).filter((node) => pencilId(node));
  const frames = Object.fromEntries(items.map((node) => [pencilId(node), node.id]));
  const missing = job.itemIds.filter((id) => !frames[id]);
  if (missing.length > 0) throw new Error(`Not in the written file: ${missing.join(", ")}`);

  const texts = new Map(
    job.notes.map(({ id }) => {
      const note = graph.getNode(frames[id]);
      return [id, note && graph.getChildren(note.id).find((child) => child.type === "TEXT")?.text];
    }),
  );
  assertNotesKept(job.notes, texts);
  assertColors(graph, job.variables, job.defaultTheme);

  const nodes = [...graph.getAllNodes()];
  const references = nodes.flatMap((node) => Object.values(node.boundVariables));
  const dangling = references.filter((id) => !graph.variables.has(id)).length;
  const local = job.kit ? 0 : references.filter((id) => !graph.variables.get(id)?.key).length;
  const kitInstances = topLevel(graph)
    .flatMap((top) => graph.flattenTree(top.id))
    .filter(({ node }) => usesKit(graph, node) && job.kitComponentNames.includes(kitName(graph, node))).length;
  if (dangling + local > 0) throw new Error(`${dangling} variable references are broken and ${local} are local copies`);
  if (!job.kit && kitInstances !== job.instances)
    throw new Error(`${kitInstances} of ${job.instances} component instances use the kit`);
  if (!job.kit && !graph.enabledLibraries.get(KIT_LIBRARY.libraryId)?.enabled)
    throw new Error("The document does not use the kit, so it would never be offered an update");
  const layers = topLevel(graph).reduce((total, top) => total + 1 + graph.flattenTree(top.id).length, 0);
  return { frames, layers, variables: graph.variables.size, variableReferences: references.length, kitInstances };
}

function kitName(graph, instance) {
  const component = graph.getNode(instance.componentId);
  const parent = graph.getNode(component.parentId);
  return parent?.type === "COMPONENT_SET" ? parent.name : component.name;
}

async function convert(job) {
  setIdSession(job.session);
  const { graph, missing } = await readPen(job.document, job.assetRoot);
  if (job.kit) {
    stabiliseVariableIds(graph);
    ensureLibraryAssetKeys(graph);
  } else {
    linkToKit(graph, decodeRevision(await readFile(job.library, "utf8")), job.kitRootIds);
    layOut(graph);
  }
  placeNotes(graph, job.notes);
  // The .pen reader names the page after the first component it meets.
  graph.updateNode(graph.getPages()[0].id, { name: job.title });
  for (const id of job.itemIds) {
    const node = graph.getNode(id);
    graph.updateNode(id, { pluginData: [...node.pluginData, { ...PENCIL_ID, value: id }] });
  }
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
