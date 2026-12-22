import { createHash } from "node:crypto";

import { headlessRenderNodes, fittedLayerRenderer } from "@open-pencil/core/io/formats/raster";
import * as library from "@open-pencil/core/library";
import { instanceLayerId, isInstanceLayerId, parseInstanceLayerId } from "@open-pencil/scene-graph/instances";
import { remapCopiedReferences } from "@open-pencil/scene-graph/transfer";
import { reconcileVariableBindings } from "@open-pencil/scene-graph/variables";

export const KIT_LIBRARY = { libraryId: "chorus-ui-kit", name: "UI Kit" };

const renamed = (ids) => (id) => ids.get(id) ?? id;

function remap(graph, { variables, collections, modes }) {
  library.remapLibraryResources(graph, [...graph.nodes.keys()], {
    variable: renamed(variables),
    collection: renamed(collections),
    mode: renamed(modes),
    style: (id) => id,
  });
}

/** An ID in OpenPencil's own `session:number` form, which it keeps when it saves. */
const stableId = (name, session = 4242) =>
  `${session}:${createHash("sha1").update(name).digest().readUInt32BE(0) & 0x7fffffff}`;

/**
 * Gives the kit's collection, modes and variables IDs made from their names. Library keys come from
 * these IDs, so a rerun of the conversion publishes under the same keys.
 */
export function stabiliseVariableIds(graph) {
  const maps = { variables: new Map(), collections: new Map(), modes: new Map() };
  const old = [...graph.variableCollections.values()];
  const oldVariables = [...graph.variables.values()];
  for (const collection of old) {
    maps.collections.set(collection.id, stableId(`collection/${collection.name}`));
    for (const mode of collection.modes) maps.modes.set(mode.modeId, stableId(`mode/${collection.name}/${mode.name}`));
  }
  for (const variable of oldVariables) maps.variables.set(variable.id, stableId(`variable/${variable.name}`));
  const ids = [...maps.collections.values(), ...maps.modes.values(), ...maps.variables.values()];
  if (new Set(ids).size !== ids.length) throw new Error("Two variables or modes were given the same ID");
  const [collectionId, modeId, variableId] = [maps.collections, maps.modes, maps.variables].map(renamed);
  for (const collection of old)
    graph.addCollection({
      ...collection,
      id: collectionId(collection.id),
      defaultModeId: modeId(collection.defaultModeId),
      modes: collection.modes.map((mode) => ({ ...mode, modeId: modeId(mode.modeId) })),
      variableIds: collection.variableIds.map(variableId),
    });
  for (const variable of oldVariables)
    graph.addVariable({
      ...variable,
      id: variableId(variable.id),
      collectionId: collectionId(variable.collectionId),
      valuesByMode: Object.fromEntries(
        Object.entries(variable.valuesByMode).map(([mode, value]) => [
          modeId(mode),
          value?.aliasId ? { ...value, aliasId: variableId(value.aliasId) } : value,
        ]),
      ),
    });
  remap(graph, maps);
  for (const collection of old) graph.removeCollection(collection.id);
}

/**
 * Gives the kit's layers IDs made from their Pencil IDs. A library update pairs old and new layers by
 * ID, and otherwise the numbers shift whenever the design file changes.
 */
export function stabiliseLayerIds(graph) {
  const ids = new Map();
  const copies = [];
  // The .pen reader makes icon components itself, numbered in the order it meets them.
  const generated = (id) => id.includes(":");
  const visit = (node, key) => {
    if (isInstanceLayerId(node.id)) copies.push(node.id);
    else ids.set(node.id, stableId(key, 4243));
    for (const [index, child] of graph.getChildren(node.id).entries())
      visit(child, generated(child.id) ? `${key}/${index}` : child.id);
  };
  for (const page of graph.getPages())
    for (const top of graph.getChildren(page.id)) visit(top, generated(top.id) ? top.name : top.id);

  const newId = renamed(ids);
  const renames = new Map(ids);
  for (const id of copies) {
    const { owner, path } = parseInstanceLayerId(id);
    renames.set(id, instanceLayerId(newId(owner), path.map(newId)));
  }
  graph.renameNodes(renames);
  // Renaming alone leaves instances pointing at the old IDs, and their icons lose their colors.
  remapCopiedReferences(graph, renames);
}

export async function createKitRevision(graph, previousRevisionId = null) {
  const revision = await library.createLibraryRevision({
    ...KIT_LIBRARY,
    graph,
    previousRevisionId,
    renderThumbnail: fittedLayerRenderer(headlessRenderNodes, library.LIBRARY_THUMBNAIL_SIZE),
  });
  await library.validateLibraryRevision(revision);
  return revision;
}

/** Keeps the revision in the kit's own document; the editor publishes the next version from it. */
export const recordPublication = library.keepLibraryPublication;

export const readPublication = library.readSourceLibraryPublication;

export const encodeRevision = (revision) => JSON.stringify(library.encodeStoredLibraryRevision(revision));

export const decodeRevision = (json) =>
  library.deserializeLibraryRevision(library.decodeStoredLibraryValue(JSON.parse(json)));

const variantsOf = (graph, root) =>
  root.type === "COMPONENT_SET" ? graph.getChildren(root.id).filter((n) => n.type === "COMPONENT") : [root];

const variantKey = (component) => JSON.stringify(Object.entries(component.componentPropertyValues).sort());

/** Moves every instance of the local component `root` to the kit's component of the same name. */
function swapToKit(graph, revision, root) {
  const locals = variantsOf(graph, root).map((c) => ({ component: c, instances: graph.getInstances(c.id) }));
  if (locals.every(({ instances }) => instances.length === 0)) return;
  const asset = revision.manifest.assets.find((a) => a.type === root.type && a.name === root.name);
  if (!asset) throw new Error(`The kit has no component named ${root.name}`);
  const { componentId, componentSetId } = library.materializeLibraryAsset(graph, revision, asset.key);
  const targets = variantsOf(graph, graph.getNode(componentSetId ?? componentId));
  for (const { component, instances } of locals) {
    const target = targets.length === 1 ? targets[0] : targets.find((t) => variantKey(t) === variantKey(component));
    if (!target) throw new Error(`The kit's ${root.name} has no variant ${component.name}`);
    for (const instance of instances) graph.swapInstanceComponent(instance.id, target.id, { keepName: true });
  }
}

/** Points the area's instances and variable references at the kit, then removes the local copies. */
export function linkToKit(graph, revision, kitRootIds) {
  const localCollections = [...graph.variableCollections.values()];
  const localVariables = [...graph.variables.values()];
  const roots = kitRootIds.map((id) => graph.getNode(id)).filter(Boolean);
  for (const root of roots) swapToKit(graph, revision, root);

  const kitVariables = new Map([...revision.graph.variables.values()].map((v) => [v.name, v.id]));
  const wanted = localVariables.map((variable) => {
    const id = kitVariables.get(variable.name);
    if (!id) throw new Error(`The kit has no variable named ${variable.name}`);
    return id;
  });
  const imported = library.importLibraryAssets(graph, revision, { variables: wanted });
  const maps = {
    variables: new Map(localVariables.map((v, i) => [v.id, imported.variables.get(wanted[i])])),
    collections: new Map(),
    modes: new Map(),
  };
  for (const local of localCollections) {
    const kit = [...graph.variableCollections.values()].find((c) => c.key && c.name === local.name);
    if (!kit) throw new Error(`The kit has no variable collection named ${local.name}`);
    maps.collections.set(local.id, kit.id);
    for (const mode of local.modes) {
      const kitMode = kit.modes.find((m) => m.name === mode.name);
      if (!kitMode) throw new Error(`The kit has no ${mode.name} mode`);
      maps.modes.set(mode.modeId, kitMode.modeId);
    }
  }
  remap(graph, maps);
  for (const root of roots) graph.deleteNode(root.id);
  for (const collection of localCollections) graph.removeCollection(collection.id);
  // Swapped instances hold the kit's Light values until now, and the file's thumbnail would show them.
  reconcileVariableBindings(graph);
  // Importing variables alone does not subscribe the document, and it would never be offered an update.
  library.bindLibraryRevision(graph, revision);
}
