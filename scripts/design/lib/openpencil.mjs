import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";

import { BUILTIN_IO_FORMATS, IORegistry } from "@open-pencil/core/io";
import { populateAllFigPages } from "@open-pencil/core/io/formats/fig";
import { measureDocumentText, measureTextHeadlessly } from "@open-pencil/core/io/formats/raster";
import { computeAllLayouts, layoutAuthoredNodes } from "@open-pencil/core/layout";
import { writeFileAtomic } from "@open-pencil/core/node/fs";
import { isDataURL, isDocumentAssetPath } from "@open-pencil/pen";
import { hasLayerOverride, recordInstanceOverride } from "@open-pencil/scene-graph/instances";

import { imageUrls, walk } from "./pen.mjs";

const io = new IORegistry(BUILTIN_IO_FORMATS);

const pageIds = (graph) => graph.getPages(true).map((page) => page.id);

export const layOut = (graph) => layoutAuthoredNodes(graph, pageIds(graph));

/**
 * The .pen reader keeps an instance's own stroke width only on the paint. Unrecorded, the next sync
 * with the component resets it.
 */
function recordStrokeWidths(graph) {
  for (const node of graph.nodes.values()) {
    const weight = node.strokes[0]?.weight;
    if (weight === undefined) continue;
    if (node.strokeWeight !== weight) graph.updateNode(node.id, { strokeWeight: weight });
    if (hasLayerOverride(graph, node, "strokes")) recordInstanceOverride(graph, node.id, ["strokeWeight"]);
  }
}

const canDecode = (dataUrl) => fetch(dataUrl).then(() => true, () => false);

/** Images the .pen reader drops without asking for them: outside the document's folder, on the web, or corrupt. */
async function droppedImages(doc) {
  const dropped = [];
  for (const url of new Set(imageUrls(doc.children)))
    if (isDataURL(url) ? !(await canDecode(url)) : !isDocumentAssetPath(url)) dropped.push(url.slice(0, 100));
  return dropped;
}

/** Icons the design names that came out with no glyph, for whatever reason. */
function emptyIcons(graph, doc) {
  const isEmpty = (node) => node?.childIds.length === 0 && node.width > 0 && node.height > 0;
  const own = [...walk(doc.children)].filter((layer) => layer.icon && isEmpty(graph.getNode(layer.id)));
  // Icons in components and in instance overrides are drawn once on this page, as "set/icon/size".
  const page = graph.getPages().find(({ name }) => name === "Icons");
  const shared = (page ? graph.getChildren(page.id) : []).filter(isEmpty).map(({ name }) => name.split("/"));
  const names = [...own.map(({ library, icon }) => [library, icon]), ...shared.filter(([, icon]) => icon)];
  return new Set(names.map(([library, icon]) => `${library || "no set"}:${icon}`));
}

/** Reads a .pen document. `assetRoot` is the folder its image paths start from. */
export async function readPen(doc, assetRoot) {
  await measureTextHeadlessly();
  const images = new Set(await droppedImages(doc));
  const root = await realpath(assetRoot);
  const readAsset = async (path) => {
    const file = await realpath(resolve(root, path)).catch(() => null);
    const inside = file && !relative(root, file).startsWith("..");
    const bytes = inside ? await readFile(file).catch(() => null) : null;
    if (!bytes) images.add(path);
    return bytes && new Uint8Array(bytes);
  };
  const data = new TextEncoder().encode(JSON.stringify(doc));
  const { graph } = await io.readDocument({ name: "design.pen", data, readAsset });
  graph.applyDerivedLayoutDuring(() => computeAllLayouts(graph));
  const status = await measureDocumentText(graph);
  layOut(graph);
  // The .pen reader leaves the index empty, and without it components look unused.
  graph.reindexInstances();
  recordStrokeWidths(graph);
  const fonts = new Set(status.faces.filter((face) => face.status !== "available").map((face) => face.family));
  return { graph, missing: { images: [...images], icons: [...emptyIcons(graph, doc)], fonts: [...fonts] } };
}

export async function readFig(path) {
  await measureTextHeadlessly();
  const { graph } = await io.readDocument({ name: path, data: new Uint8Array(await readFile(path)) });
  populateAllFigPages(graph);
  graph.applyDerivedLayoutDuring(() => computeAllLayouts(graph));
  await measureDocumentText(graph);
  return graph;
}

export async function writeFig(graph, path) {
  const { data } = await io.writeDocument("fig", graph, { renderThumbnail: true });
  await writeFileAtomic(path, data);
}
