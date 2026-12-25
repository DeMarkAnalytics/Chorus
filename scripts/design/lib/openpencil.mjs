import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { getCanvasKit } from "@open-pencil/core/canvaskit";
import { BUILTIN_IO_FORMATS, IORegistry } from "@open-pencil/core/io";
import { populateAllFigPages } from "@open-pencil/core/io/formats/fig";
import { measureDocumentText, measureTextHeadlessly } from "@open-pencil/core/io/formats/raster";
import { computeAllLayouts, layoutAuthoredNodes } from "@open-pencil/core/layout";
import { DEFAULT_FONT_FAMILY } from "@open-pencil/core/constants";
import { fallbackDrawsCharacter, fontManager, textFontFace } from "@open-pencil/core/text";
import { writeFileAtomic } from "@open-pencil/core/node/fs";
import { isDataURL, isDocumentAssetPath } from "@open-pencil/pen";
import { findInstanceAncestor, hasLayerOverride, recordInstanceOverride } from "@open-pencil/scene-graph/instances";

import { imageUrls, walk } from "./pen.mjs";

// Not among the package's exports. package.json pins the exact version, so the path holds.
const { fontGlyphCoverageSync, shardCovers } = await import(
  new URL("../node_modules/@open-pencil/core/dist/text/font/glyphs.js", import.meta.url)
);

/**
 * Draws the symbols the design's fonts lack, such as ▸ ▾ ◉. Chosen because it reaches no further above
 * or below the line than IBM Plex Sans and Inter do: a taller font makes the line taller, which moves
 * every layer below the text.
 */
export const SYMBOL_FONT = "Cascadia Code";

const SYMBOL_STYLE = { fontFamily: SYMBOL_FONT, fontWeight: 400, italic: false };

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

/**
 * The layers of one kind, each with the node it was read as. One in a component or an instance is
 * refused: an instance draws its own copy under another ID, which the repairs below would not reach.
 */
function* readAs(graph, doc, matches) {
  const inComponent = new Set(walk(doc.children.filter((node) => node.reusable)));
  for (const layer of walk(doc.children)) {
    if (!matches(layer)) continue;
    const node = graph.getNode(layer.id);
    if (!node || inComponent.has(layer))
      throw new Error(`${layer.type} ${layer.id} is in a component or an instance, where its repair would miss the copies`);
    yield [layer, node];
  }
}

/**
 * The .pen reader has no line layer. It reads one as an empty frame, and the stroke inside a frame
 * with no width or no height draws nothing. A line runs from its box's first corner to the opposite one.
 */
function drawLines(graph, doc) {
  for (const [, node] of readAs(graph, doc, (layer) => layer.type === "line")) {
    const strokes = node.strokes.map((stroke) => ({ ...stroke, align: "CENTER" }));
    graph.updateNode(node.id, { type: "LINE", strokeAlign: "CENTER", strokes });
  }
}

/** The .pen reader leaves out underline and strikethrough, because pen.dev did not draw them. The designs ask for them. */
function decorateText(graph, doc) {
  const decorated = (layer) => layer.type === "text" && (layer.underline || layer.strikethrough);
  for (const [layer, node] of readAs(graph, doc, decorated))
    graph.updateNode(node.id, { textDecoration: layer.underline ? "UNDERLINE" : "STRIKETHROUGH" });
}

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

/** Whether OpenPencil finds the character a font by itself: emoji, and what its CJK and Arabic fallbacks draw. */
const hasFallback = (character) =>
  EMOJI.test(character) || fallbackDrawsCharacter("cjk", character) || fallbackDrawsCharacter("arabic", character);

/** Whether a loaded face has the character, in its own file or in a part a web font was split into. */
const draws = (family, style, character) =>
  fontGlyphCoverageSync(family, style, character) !== "missing" ||
  fontManager.shardData(family, style).some((part) => shardCovers(part, character));

/**
 * Gives the characters no font draws to the symbol font, and returns them. OpenPencil falls back to its
 * default font, and past that only for emoji, CJK and Arabic, so a symbol such as ▸ came out as an empty box.
 */
function giveSymbolFont(graph) {
  const given = new Set();
  for (const node of graph.nodes.values()) {
    if (node.type !== "TEXT" || !node.text) continue;
    const { family, style } = textFontFace(node);
    const runs = [];
    let start = 0;
    for (const character of node.text) {
      const undrawn =
        character.trim() && !hasFallback(character) &&
        !draws(family, style, character) && !draws(DEFAULT_FONT_FAMILY, style, character);
      if (undrawn) runs.push({ start, length: character.length, style: SYMBOL_STYLE });
      if (undrawn) given.add(character);
      start += character.length;
    }
    if (runs.length > 0) graph.updateNode(node.id, { styleRuns: [...node.styleRuns, ...runs] });
  }
  return given;
}

/**
 * A layer that stretches across a frame, where the frame takes that size from its other children, keeps
 * the size the first layout gave it, before any text was measured. The frame then takes that stale size
 * too. Starting the layer from nothing lets the frame take the size of the others, as the design says.
 */
function resetStretched(graph) {
  for (const frame of graph.nodes.values()) {
    if (frame.layoutMode !== "HORIZONTAL" && frame.layoutMode !== "VERTICAL") continue;
    if (frame.counterAxisSizing !== "HUG" || findInstanceAncestor(graph, frame.id)) continue;
    const inFlow = graph.getChildren(frame.id).filter((child) => child.visible && child.layoutPositioning !== "ABSOLUTE");
    const stretched = inFlow.filter((child) => child.layoutAlignSelf === "STRETCH" && child.type !== "TEXT");
    // With nothing else in the frame, the stretched layers' own size is the only one there is.
    if (stretched.length === inFlow.length) continue;
    const across = frame.layoutMode === "HORIZONTAL" ? "height" : "width";
    for (const child of stretched) graph.updateNode(child.id, { [across]: 0 });
  }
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
  drawLines(graph, doc);
  decorateText(graph, doc);
  let status = await measureDocumentText(graph);
  const symbols = giveSymbolFont(graph);
  // Loads the symbol font. One that does not load is among the missing fonts below.
  if (symbols.size > 0) status = await measureDocumentText(graph);
  const characters = [...symbols].filter((character) => !draws(SYMBOL_FONT, "Regular", character));
  resetStretched(graph);
  layOut(graph);
  // The .pen reader leaves the index empty, and without it components look unused.
  graph.reindexInstances();
  recordStrokeWidths(graph);
  const fonts = new Set(status.faces.filter((face) => face.status !== "available").map((face) => face.family));
  return { graph, missing: { images: [...images], icons: [...emptyIcons(graph, doc)], fonts: [...fonts], characters } };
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
