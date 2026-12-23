// Computed from other fields, by each tab for itself.
const DERIVED = ["source", "derivedLayout", "derivedTextGlyphs", "derivedTextHeight", "textPicture", "instanceOverrides"];

// Everything a parsed .fig file stores, as one flat list: layers, variables and collections.
export function layers(graph) {
  const nodes = new Map([...graph.getAllNodes()].map(node => [node.id, node]));
  const names = new Map();
  // A .fig file keeps no IDs for the layers inside an instance, so name them by position.
  function visit(node, name, inInstance) {
    names.set(node.id, name);
    inInstance ||= node.type === "INSTANCE";
    node.childIds?.forEach((id, i) => {
      if (nodes.has(id)) visit(nodes.get(id), inInstance ? name + "/" + i : id, inInstance);
    });
  }
  for (const node of nodes.values()) if (!nodes.has(node.parentId)) visit(node, node.id, false);
  const named = id => names.get(id) ?? id;
  const list = [...nodes.values()].map(node => {
    const layer = { ...node, id: named(node.id), parentId: named(node.parentId), childIds: node.childIds?.map(named) };
    for (const key of DERIVED) delete layer[key];
    // OpenPencil's own entries. A tab that loaded a file writes default markers that others don't.
    layer.pluginData = node.pluginData?.filter(entry => entry.pluginId !== "open-pencil" || entry.value !== "AUTO");
    return layer;
  });
  return [...list, ...graph.variables.values(), ...graph.variableCollections.values()];
}

// The name `layers` gives one of the editor's layers. Runs in the page.
export function layerName(id) {
  const { graph } = window.openPencil.getStore();
  let name = id, path = "";
  for (let node = graph.getNode(id), parent; (parent = node && graph.getNode(node.parentId)); node = parent) {
    path = "/" + parent.childIds.indexOf(node.id) + path;
    if (parent.type === "INSTANCE") name = parent.id + path;
  }
  return name;
}

// The .fig file this tab would save now, in base64. Runs in the page.
export async function exportFile(documentId) {
  const store = window.openPencil.getStore();
  if (store.getStorageBinding()?.documentId !== documentId) throw Error();
  for (const page of store.graph.getPages()) await store.loadPageNodes(page.id);
  let text = "";
  await store.saveFigFileCopy(async bytes => {
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  });
  return btoa(text);
}
