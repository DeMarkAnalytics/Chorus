// Computed from other fields, by each tab for itself.
const DERIVED = ["source", "derivedLayout", "derivedTextGlyphs", "derivedTextHeight", "textPicture", "instanceOverrides"];

export const image = hash => ({ id: "image " + hash, type: "IMAGE" });

// Everything a parsed .fig file stores, as one flat list: layers, variables, collections and images.
export function layers(graph) {
  const nodes = new Map([...graph.getAllNodes()].map(node => [node.id, node]));
  const names = new Map(), hidden = [];
  // Each export makes up IDs for the layers inside an instance and for hidden pages, such as the
  // one that holds variables and styles. Name the layers by position, and those pages by name.
  function visit(node, name, inInstance) {
    if (node.type === "CANVAS" && node.internalOnly) {
      name = "hidden page " + node.name + " " + hidden.filter(page => page === node.name).length;
      hidden.push(node.name);
    }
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
  // Export numbers component properties again in every tab. Rename only the fields that hold their
  // IDs, since a person's own text can look like one.
  const property = id => properties.get(id) ?? id;
  const renamed = value => {
    if (Array.isArray(value)) return value.map(renamed);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, key === "propertyId" || key === "propDefId" ? property(item) : renamed(item)]));
  };
  const renamedKeys = (value, isId = () => true) => value
    && Object.fromEntries(Object.entries(value).map(([key, item]) => [isId(key) ? property(key) : key, item]));
  const behaviour = value => ({ ...renamed(value),
    parts: Object.fromEntries(Object.entries(value.parts ?? {}).map(([part, id]) => [part, property(id)])) });
  // OpenPencil's own entries. Cloud saves leave comments out and an exported copy keeps them, and
  // only a tab that loaded a file writes "AUTO" for a default.
  const ownData = entry => {
    if (entry.pluginId !== "open-pencil") return entry;
    if (entry.key === "comments" || entry.value === "AUTO") return null;
    try {
      const value = JSON.parse(entry.value);
      return { ...entry, value: entry.key === "behaviour" ? behaviour(value) : value };
    } catch { return entry; }
  };
  const list = [...nodes.values()].map(node => {
    const layer = { ...node, id: named(node.id), parentId: named(node.parentId), childIds: node.childIds?.map(named) };
    layer.componentPropertyDefinitions = node.componentPropertyDefinitions?.map(item => ({ ...item, id: property(item.id) }));
    layer.componentPropertyReferences = renamed(node.componentPropertyReferences);
    layer.variantPropSpecs = renamed(node.variantPropSpecs);
    layer.componentPropertyAssignments = renamedKeys(node.componentPropertyAssignments);
    // Keyed by the property's name, or by its ID when the parser can't find the name.
    layer.componentPropertyValues = renamedKeys(node.componentPropertyValues,
      key => node.variantPropSpecs?.some(spec => spec.propDefId === key));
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

// The .fig file this tab would save now, in base64, or null if OpenPencil can't write it. Runs in the page.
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
  } catch (error) { if (error !== done) return null; }
  return btoa(text);
}
