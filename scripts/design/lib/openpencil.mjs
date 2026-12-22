import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { getCanvasKit } from "@open-pencil/core/canvaskit";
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

/** An image address short enough to print, and still different for every image. */
const imageLabel = (url) =>
  isDataURL(url) ? `${url.slice(0, 40)}… (${createHash("sha256").update(url).digest("hex").slice(0, 12)})` : url;

/** Whether OpenPencil can draw these bytes. Its reader takes any bytes, and its painter skips what it can't decode. */
async function isImage(bytes) {
  const image = (await getCanvasKit()).MakeImageFromEncoded(bytes);
  image?.delete();
  return Boolean(image);
}

const isDataImage = (url) =>
  fetch(url).then(async (response) => isImage(new Uint8Array(await response.arrayBuffer()))).catch(() => false);

/** Images the .pen reader drops without asking for them: outside the document's folder, on the web, or corrupt. */
async function droppedImages(doc) {
  const dropped = [];
  for (const url of new Set(imageUrls(doc.children)))
    if (isDataURL(url) ? !(await isDataImage(url)) : !isDocumentAssetPath(url)) dropped.push(imageLabel(url));
  return dropped;
}

/** Icons the design names that came out with no glyph, for whatever reason. */
function emptyIcons(graph, doc) {
  const isEmpty = (node) => node?.childIds.length === 0 && node.width > 0 && node.height > 0;
  const own = [...walk(doc.children)].filter((layer) => layer.icon && isEmpty(graph.getNode(layer.id)));
  // Icons in components and in instance overrides are drawn once on this page, as "set/icon/size".
  // The first page holds the design, and is named after its first item, so it could be "Icons" too.
  const page = graph.getPages().slice(1).find(({ name }) => name === "Icons");
  const shared = (page ? graph.getChildren(page.id) : []).filter(isEmpty).map(({ name }) => name.split("/"));
  const names = [...own.map(({ library, icon }) => [library, icon]), ...shared.filter(([, icon]) => icon)];
  return new Set(names.map(([library, icon]) => `${library || "no set"}:${icon}`));
}

/** On Windows the way to another drive is an absolute path, not one with "..". */
const isInside = (folder, file) => {
  const path = relative(folder, file);
  return !path.startsWith("..") && !isAbsolute(path);
};

/** Reads a .pen document. `assetRoot` is the folder its image paths start from. */
export async function readPen(doc, assetRoot) {
  await measureTextHeadlessly();
  const images = new Set(await droppedImages(doc));
  const root = await realpath(assetRoot);
  const readAsset = async (path) => {
    const asked = resolve(root, path);
    const file = isInside(root, asked) ? await realpath(asked).catch(() => null) : null;
    const bytes = file && isInside(root, file) ? await readFile(file).catch(() => null) : null;
    if (!bytes || !(await isImage(bytes))) images.add(path);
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
