// Export numbers component properties again in every tab, so these fields need stable names.
const PROPERTY_FIELDS = ["componentPropertyDefinitions", "componentPropertyReferences", "componentPropertyAssignments",
  "componentPropertyValues", "variantPropSpecs"];

// Computed from other fields, by each tab for itself.
const DERIVED = ["source", "derivedLayout", "derivedTextGlyphs", "derivedTextHeight", "textPicture", "instanceOverrides"];

export const image = hash => ({ id: "image " + hash, type: "IMAGE" });

// Everything a parsed .fig file stores, as one flat list: layers, variables, collections and images.
export function layers(graph) {
  const nodes = new Map([...graph.getAllNodes()].map(node => [node.id, node]));
  const names = new Map();
  // Each export makes up IDs for the layers inside an instance and for the hidden page that holds
  // variables and styles. Name the layers by position, and that page by what it is.
  function visit(node, name, inInstance) {
    if (node.type === "CANVAS" && node.internalOnly) name = "hidden page";
    names.set(node.id, name);
    inInstance ||= node.type === "INSTANCE";
    node.childIds?.forEach((id, i) => {
      if (nodes.has(id)) visit(nodes.get(id), inInstance ? name + "/" + i : id, inInstance);
    });
  }
  for (const node of nodes.values()) if (!nodes.has(node.parentId)) visit(node, node.id, false);
  const named = id => names.get(id) ?? id;
  const properties = new Map();
  for (const node of nodes.values()) {
    node.componentPropertyDefinitions?.forEach(({ id }, i) => {
      if (!properties.has(id)) properties.set(id, named(node.id) + "#" + i);
    });
  }
  const renamed = value => {
    if (typeof value === "string") return properties.get(value) ?? value;
    if (Array.isArray(value)) return value.map(renamed);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [renamed(key), renamed(item)]));
  };
  // OpenPencil's own entries. Cloud saves leave comments out and an exported copy keeps them, and
  // only a tab that loaded a file writes "AUTO" for a default.
  const ownData = entry => {
    if (entry.pluginId !== "open-pencil") return entry;
    if (entry.key === "comments" || entry.value === "AUTO") return null;
    try { return { ...entry, value: renamed(JSON.parse(entry.value)) }; } catch { return entry; }
  };
  const list = [...nodes.values()].map(node => {
    const layer = { ...node, id: named(node.id), parentId: named(node.parentId), childIds: node.childIds?.map(named) };
    for (const key of PROPERTY_FIELDS) if (key in layer) layer[key] = renamed(layer[key]);
    for (const key of DERIVED) delete layer[key];
    // The parser leaves these outside the layer's own fields.
    if (node.type === "CANVAS") {
      const { backgroundColor, backgroundPaints } = node.source?.fig?.rawNodeFields ?? {};
      layer.background = { backgroundColor, backgroundPaints };
    }
    if (node.id === graph.rootId) layer.colorSpace = graph.documentColorSpace;
    layer.pluginData = node.pluginData?.map(ownData).filter(Boolean);
    return layer;
  });
  return [...list, ...graph.variables.values(), ...graph.variableCollections.values(), ...[...graph.images.keys()].map(image)];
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
  const done = Error();
  try {
    await store.saveFigFileCopy(async bytes => {
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      // Returning would mark the tab's edits as saved, and the room would believe it.
      throw done;
    });
  } catch (error) { if (error !== done) throw error; }
  return btoa(text);
}
