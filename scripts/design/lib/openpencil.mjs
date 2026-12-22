import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

import { defaultIcons } from "@open-pencil/core/icons";
import { BUILTIN_IO_FORMATS, IORegistry } from "@open-pencil/core/io";
import { populateAllFigPages } from "@open-pencil/core/io/formats/fig";
import { measureDocumentText, measureTextHeadlessly } from "@open-pencil/core/io/formats/raster";
import { computeAllLayouts, layoutAuthoredNodes } from "@open-pencil/core/layout";
import { writeFileAtomic } from "@open-pencil/core/node/fs";
import { isDataURL, penAssets } from "@open-pencil/pen";
import { hasLayerOverride, recordInstanceOverride } from "@open-pencil/scene-graph/instances";

import { imageUrls, walk } from "./pen.mjs";

const io = new IORegistry(BUILTIN_IO_FORMATS);

const pageIds = (graph) => graph.getPages(true).map((page) => page.id);

export const layOut = (graph) => layoutAuthoredNodes(graph, pageIds(graph));

/** Records what the icon service could not deliver; OpenPencil would draw those icons empty. */
function recordingIcons(missing) {
  return {
    ...defaultIcons,
    async icons(names, ...rest) {
      const found = await defaultIcons.icons(names, ...rest).catch(() => new Map());
      for (const name of names) if (!found.has(name)) missing.add(name);
      return found;
    },
  };
}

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

/** Icon sets the .pen reader doesn't know. It leaves their icons out without asking for them. */
function unknownIconSets(doc) {
  const isKnown = (library) => penAssets({ ...doc, children: [{ type: "icon", icon: "any", library }] }).icons.length > 0;
  const setOf = (layer) => layer.library ?? (layer.type === "icon" && layer.icon ? "none" : undefined);
  const sets = new Set([...walk(doc.children)].map(setOf).filter(Boolean));
  return [...sets].filter((library) => !isKnown(library)).map((library) => `from set "${library}"`);
}

/** Reads a .pen document. `assetRoot` is the folder its image paths start from. */
export async function readPen(doc, assetRoot) {
  await measureTextHeadlessly();
  const loadedImages = new Set();
  const missingIcons = new Set(unknownIconSets(doc));
  const readAsset = async (path) => {
    const file = resolve(assetRoot, path);
    const inside = !relative(assetRoot, file).startsWith("..");
    const bytes = inside ? await readFile(file).catch(() => null) : null;
    if (bytes) loadedImages.add(path);
    return bytes && new Uint8Array(bytes);
  };
  const data = new TextEncoder().encode(JSON.stringify(doc));
  const { graph } = await io.readDocument(
    { name: "design.pen", data, readAsset },
    { icons: recordingIcons(missingIcons) },
  );
  graph.applyDerivedLayoutDuring(() => computeAllLayouts(graph));
  const status = await measureDocumentText(graph);
  layOut(graph);
  // The .pen reader leaves the index empty, and without it components look unused.
  graph.reindexInstances();
  recordStrokeWidths(graph);
  const fonts = new Set(status.faces.filter((face) => face.status !== "available").map((face) => face.family));
  // Compared with the document because the reader never asks for images on the web or outside its folder.
  const images = new Set(imageUrls(doc.children).filter((url) => !isDataURL(url) && !loadedImages.has(url)));
  return { graph, missing: { images: [...images], icons: [...missingIcons], fonts: [...fonts] } };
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
