import { findInstanceAncestor } from "@open-pencil/scene-graph/instances";
import { parseColor } from "@open-pencil/scene-graph/color";

import { KIT_LIBRARY } from "./kit.mjs";
import { readFig, wholeSidesHidden } from "./openpencil.mjs";
import { assertNotesKept, resolveVariable } from "./pen.mjs";

export const PENCIL_ID = { pluginId: "chorus-design", key: "pencil-id" };
const pencilId = (node) =>
  node.pluginData.find((e) => e.pluginId === PENCIL_ID.pluginId && e.key === PENCIL_ID.key)?.value;

export const topLevel = (graph) => graph.getPages().flatMap((page) => graph.getChildren(page.id));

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
      const variable = variables.get(name);
      const actual = variable && graph.resolveVariable(variable.id, mode.modeId);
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

/** The component an instance shows, or the set that component is a variant of. */
function componentOf(graph, node) {
  const component = node.type === "INSTANCE" ? graph.getNode(node.componentId) : undefined;
  const parent = component && graph.getNode(component.parentId);
  return parent?.type === "COMPONENT_SET" ? parent : component;
}

const usesKit = (graph, node, names) => {
  const component = componentOf(graph, node);
  return component?.librarySource?.identity.libraryId === KIT_LIBRARY.libraryId && names.includes(component.name);
};

/** Throws unless each of these layers is an instance of a kit component. A total alone can hide a swap. */
export function assertKitInstances(graph, ids, names) {
  const loose = ids.filter((id) => !graph.getNode(id) || !usesKit(graph, graph.getNode(id), names));
  if (loose.length > 0) throw new Error(`These are no longer instances of a kit component: ${loose.join(", ")}`);
}

/** Reads the written file back and checks it against what went in. */
export async function verify(job) {
  const graph = await readFig(job.output);
  // Icon components have a page of their own and never were frames in the design file.
  const items = topLevel(graph).filter((node) => pencilId(node));
  const frames = Object.fromEntries(items.map((node) => [pencilId(node), node.id]));
  const missing = job.itemIds.filter((id) => !frames[id]);
  if (missing.length > 0) throw new Error(`Not in the written file: ${missing.join(", ")}`);

  const nodes = [...graph.getAllNodes()];
  const written = new Map(nodes.map((node) => [pencilId(node), node]));
  const textOf = (note) => note && graph.getChildren(note.id).find((child) => child.type === "TEXT")?.text;
  assertNotesKept(job.notes, new Map(job.notes.map(({ id }) => [id, textOf(written.get(id))])));
  assertColors(graph, job.variables, job.defaultTheme);
  // The border repair ran before the screens were linked to the kit and laid out once more.
  const hidden = wholeSidesHidden(graph).map((frame) => `${pencilId(frame) ?? frame.id} (${frame.name})`);
  if (hidden.length > 0) throw new Error(`A whole side of the border is under the frame's own layers: ${hidden.join(", ")}`);

  const references = nodes.flatMap((node) => Object.values(node.boundVariables));
  const dangling = references.filter((id) => !graph.variables.has(id)).length;
  const local = job.kit ? 0 : references.filter((id) => !graph.variables.get(id)?.key).length;
  const layers = graph.getPages().flatMap((page) => graph.flattenTree(page.id).map(({ node }) => node));
  const kitInstances = layers.filter((node) => {
    // An instance inside another one came with that component; the design file does not list it.
    if (findInstanceAncestor(graph, node.parentId)) return false;
    return usesKit(graph, node, job.kitComponentNames);
  }).length;
  if (dangling + local > 0) throw new Error(`${dangling} variable references are broken and ${local} are local copies`);
  if (!job.kit && kitInstances !== job.instanceIds.length)
    throw new Error(`${kitInstances} of ${job.instanceIds.length} component instances use the kit`);
  if (!job.kit && !graph.enabledLibraries.get(KIT_LIBRARY.libraryId)?.enabled)
    throw new Error("The document does not use the kit, so it would never be offered an update");
  return { frames, layers: layers.length, variables: graph.variables.size, variableReferences: references.length, kitInstances };
}
