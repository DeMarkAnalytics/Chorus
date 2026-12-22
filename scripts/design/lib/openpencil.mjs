import { readFile, rename, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

import { defaultIcons } from "@open-pencil/core/icons";
import { BUILTIN_IO_FORMATS, IORegistry } from "@open-pencil/core/io";
import { populateAllFigPages } from "@open-pencil/core/io/formats/fig";
import { headlessRenderer } from "@open-pencil/core/io/formats/raster";
import {
  computeAllLayouts,
  installTextMeasurer,
  layOutPreparedText,
  layoutAuthoredNodes,
} from "@open-pencil/core/layout";
import { installTextInkMeasurer, prepareGraphFonts } from "@open-pencil/core/text";

// Follows the CLI's own `convert` (packages/cli/src/headless.ts at v0.18.0), which it does not export.
const io = new IORegistry(BUILTIN_IO_FORMATS);
const unmeasured = new Set();
let renderer;

const pageIds = (graph) => graph.getPages(true).map((page) => page.id);

async function measureText() {
  if (renderer) return renderer;
  renderer = await headlessRenderer();
  installTextMeasurer((node, maxWidth) => {
    const size = renderer.measureTextNode(node, maxWidth);
    const pending = size ? renderer.nodeFontReadiness(node) === "substituted" : node.type === "TEXT" && node.text;
    if (pending) unmeasured.add(node.id);
    return size;
  });
  installTextInkMeasurer((node) => renderer.measureTextInk(node));
  return renderer;
}

async function loadFonts(graph) {
  await measureText();
  const status = await prepareGraphFonts(graph, pageIds(graph));
  renderer.syncFontGeneration();
  const texts = [...unmeasured].filter((id) => graph.getNode(id));
  unmeasured.clear();
  graph.applyDerivedLayoutDuring(() => layOutPreparedText(graph, texts));
  return status;
}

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

/** Reads a .pen document. `assetRoot` is the folder its image paths start from. */
export async function readPen(doc, assetRoot) {
  await measureText();
  const missing = { images: new Set(), icons: new Set() };
  const readAsset = async (path) => {
    const file = resolve(assetRoot, path);
    const inside = !relative(assetRoot, file).startsWith("..");
    const bytes = inside ? await readFile(file).catch(() => null) : null;
    if (!bytes) missing.images.add(path);
    return bytes && new Uint8Array(bytes);
  };
  const data = new TextEncoder().encode(JSON.stringify(doc));
  const { graph } = await io.readDocument(
    { name: "design.pen", data, readAsset },
    { icons: recordingIcons(missing.icons) },
  );
  graph.applyDerivedLayoutDuring(() => computeAllLayouts(graph));
  const status = await loadFonts(graph);
  layOut(graph);
  // The .pen reader leaves the index empty, and without it components look unused.
  graph.instanceIndex.clear();
  for (const node of graph.nodes.values()) {
    if (!node.componentId) continue;
    const instances = graph.instanceIndex.get(node.componentId) ?? new Set();
    graph.instanceIndex.set(node.componentId, instances.add(node.id));
  }
  const fonts = new Set(status.faces.filter((face) => face.status !== "available").map((face) => face.family));
  return { graph, missing: { images: [...missing.images], icons: [...missing.icons], fonts: [...fonts] } };
}

export async function readFig(path) {
  await measureText();
  const { graph } = await io.readDocument({ name: path, data: new Uint8Array(await readFile(path)) });
  populateAllFigPages(graph);
  graph.applyDerivedLayoutDuring(() => computeAllLayouts(graph));
  await loadFonts(graph);
  return graph;
}

export async function writeFig(graph, path) {
  const { data } = await io.writeDocument("fig", graph, { renderThumbnail: true });
  await writeFile(`${path}.tmp`, data);
  await rename(`${path}.tmp`, path);
}
