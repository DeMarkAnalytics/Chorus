// Playwright serializes this function into the editor, so keep it self-contained.
// The parser runs exactly the same projection on the downloaded graph.
export async function layers(source) {
  let graph = source;
  if (typeof source === "string") {
    const store = window.openPencil.getStore();
    if (store.getStorageBinding()?.documentId !== source) throw Error();
    graph = store.graph;
    for (const page of graph.getPages()) await store.loadPageNodes(page.id);
  }
  const nodes = new Map([...graph.getAllNodes()].map(n => [n.id, n]));
  // Saving variables adds a hidden page, which the live editor doesn't have.
  const hidden = id => {
    const node = nodes.get(id);
    return !!node && (!!node.internalOnly || hidden(node.parentId));
  };
  // A .fig file keeps no IDs for the layers inside an instance, so name them by position.
  const stable = id => {
    const parent = nodes.get(nodes.get(id)?.parentId);
    if (!parent) return id;
    const base = stable(parent.id);
    return parent.type === "INSTANCE" || base !== parent.id ? base + "/" + parent.childIds.indexOf(id) : id;
  };
  return [...nodes.values()].filter(n => !hidden(n.id)).map(n => {
    const { type, name } = n;
    const id = stable(n.id), parentId = n.parentId && stable(n.parentId), childIds = n.childIds?.filter(child => !hidden(child)).map(stable);
    // The document root is synthetic, but its child order is persisted.
    if (id === graph.rootId) return { id, childIds };
    // Pages are unbounded. The editor reports 0×0 and .fig supplies 100×100.
    const layer = { id, type, name, parentId, childIds };
    if (type === "CANVAS") return layer;
    const keys = ["x", "y", "width", "height", "rotation", "text", "visible", "opacity",
      "cornerRadius"];
    // The file reader materializes defaults omitted by the live editor.
    const blend = item => ({ ...item, blendMode: item.blendMode ?? "NORMAL" });
    layer.fills = (n.fills ?? []).map(blend);
    layer.strokes = (n.strokes ?? []).map(stroke => ({ ...blend(stroke), dashPattern: stroke.dashPattern ?? [] }));
    // A .fig file has one name for both blur types, so it cannot tell them apart.
    layer.effects = (n.effects ?? []).map(effect => ({
      ...blend(effect),
      type: effect.type === "LAYER_BLUR" ? "FOREGROUND_BLUR" : effect.type,
      showShadowBehindNode: effect.showShadowBehindNode ?? true,
    }));
    if (type === "TEXT") keys.push("fontFamily", "fontSize", "fontWeight", "italic");
    for (const key of keys) layer[key] = n[key];
    return layer;
  });
}
