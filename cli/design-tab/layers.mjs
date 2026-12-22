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
  return [...graph.getAllNodes()].map(n => {
    const { id, type, name, parentId, childIds } = n;
    // The document root is synthetic, but its child order is persisted.
    if (id === graph.rootId) return { id, childIds };
    // Pages are unbounded. The editor reports 0×0 and .fig supplies 100×100.
    const layer = { id, type, name, parentId, childIds };
    if (type === "CANVAS") return layer;
    const keys = ["x", "y", "width", "height", "rotation", "text", "visible", "opacity",
      "effects", "cornerRadius"];
    // The file reader materializes the default blend mode omitted by the live editor.
    for (const kind of ["fills", "strokes"]) {
      layer[kind] = (n[kind] ?? []).map(paint => ({ ...paint, blendMode: paint.blendMode ?? "NORMAL" }));
    }
    if (type === "TEXT") keys.push("fontFamily", "fontSize", "fontWeight", "italic");
    for (const key of keys) layer[key] = n[key];
    return layer;
  });
}
