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
import { CORNER_FIELDS, STROKE_FIELDS } from "@open-pencil/scene-graph/fields";
import { strokeSideWeights } from "@open-pencil/scene-graph/geometry";
import { findInstanceAncestor, hasLayerOverride, recordInstanceOverride } from "@open-pencil/scene-graph/instances";
import { flowChildren, isStackLayout } from "@open-pencil/scene-graph/layout";

import { imageUrls, walk } from "./pen.mjs";

// Not among the package's exports. package.json pins the exact version, so the paths hold.
const internal = (path) => import(new URL(`../node_modules/@open-pencil/core/dist/text/font/${path}`, import.meta.url));
const { fontGlyphCoverageSync, shardCovers } = await internal("glyphs.js");
const { loadedFace } = await internal("families.js");

/**
 * Draws the symbols the design's fonts lack, such as ▸ ▾ ◉. Chosen because it reaches no further above
 * or below the line than IBM Plex Sans and Inter do: a taller font makes the line taller, which moves
 * every layer below the text.
 */
export const SYMBOL_FONT = "Cascadia Code";

const SYMBOL_STYLE = { fontFamily: SYMBOL_FONT, fontWeight: 400, italic: false };

const io = new IORegistry(BUILTIN_IO_FORMATS);

const pageIds = (graph) => graph.getPages(true).map((page) => page.id);

/** The `Border` layers of each document: see `drawBorderOnTop`. */
const borderLayers = new WeakMap();

/** Lays the document out again. Every pass starts the stretched layers from nothing: see `resetStretched`. */
export function layOut(graph) {
  const narrowed = resetStretched(graph);
  const heights = narrowed ? new Map([...graph.nodes.values()].map((node) => [node.id, node.height])) : undefined;
  layoutAuthoredNodes(graph, pageIds(graph));
  // Text in a layer that started from no width was wrapped at that width, and every layer around it took
  // that height. The widths are right now, so all heights go back to where this pass found them.
  if (heights) {
    for (const node of graph.nodes.values()) if (heights.has(node.id) && node.height !== heights.get(node.id)) graph.updateNode(node.id, { height: heights.get(node.id) });
    layoutAuthoredNodes(graph, pageIds(graph));
  }
  // A frame that started from nothing grew back by its whole size, and its border layer with it.
  for (const id of borderLayers.get(graph) ?? []) {
    const layer = graph.getNode(id);
    const frame = layer && graph.getNode(layer.parentId);
    if (frame && (layer.width !== frame.width || layer.height !== frame.height))
      graph.updateNode(id, { x: 0, y: 0, width: frame.width, height: frame.height });
  }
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
  // The node's alignment goes to each of its strokes too.
  for (const [, node] of readAs(graph, doc, (layer) => layer.type === "line"))
    graph.updateNode(node.id, { type: "LINE", strokeAlign: "CENTER" });
}

/** The .pen reader leaves out underline and strikethrough, because pen.dev did not draw them. The designs ask for them. */
function decorateText(graph, doc) {
  const marked = (layer) => layer.underline || layer.strikethrough;
  // What an instance changes in its own copy of a layer holds only the change, so it names no type.
  for (const instance of walk(doc.children))
    for (const [id, change] of Object.entries(instance.descendants ?? {}))
      if (change.type === undefined && marked(change))
        throw new Error(`text ${id} is in a component or an instance, where its repair would miss the copies`);
  const decorated = (layer) => layer.type === "text" && marked(layer);
  for (const [layer, node] of readAs(graph, doc, decorated)) {
    if (layer.underline && layer.strikethrough) throw new Error(`text ${layer.id} has an underline and a strikethrough, and OpenPencil draws one of them`);
    graph.updateNode(node.id, { textDecoration: layer.underline ? "UNDERLINE" : "STRIKETHROUGH" });
  }
}

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

/** Whether OpenPencil finds the character a font by itself: emoji, and what its CJK and Arabic fallbacks draw. */
const hasFallback = (character) =>
  EMOJI.test(character) || fallbackDrawsCharacter("cjk", character) || fallbackDrawsCharacter("arabic", character);

/** Whether a loaded face has the character, in its own file or in a part a web font was split into. */
const has = (family, style, character) =>
  fontGlyphCoverageSync(family, style, character) === "has" ||
  fontManager.shardData(family, style).some((part) => shardCovers(part, character));

/**
 * Whether the family draws the character for text that asks for `face`. OpenPencil draws in the face the
 * family has loaded nearest to that one, so a family without the asked weight still counts. A family with
 * no face loaded draws nothing.
 */
const draws = (family, { weight, italic, style }, character) => {
  const loaded = loadedFace(family, weight, italic, style);
  return Boolean(loaded) && has(family, loaded.style, character);
};

/** Characters with no shape of their own: controls, joiners, and marks that change the character before them. */
const SHAPELESS = /[\p{Cc}\p{Cf}\p{Mn}\p{Me}]/u;

/**
 * Gives the characters no font draws to the symbol font, and returns them. OpenPencil falls back to its
 * default font, and past that only for emoji, CJK and Arabic, so a symbol such as ▸ came out as an empty box.
 */
function giveSymbolFont(graph) {
  const given = new Set();
  for (const node of graph.nodes.values()) {
    if (node.type !== "TEXT" || !node.text) continue;
    const face = textFontFace(node);
    const runs = [];
    let start = 0;
    for (const character of node.text) {
      const undrawn =
        character.trim() && !SHAPELESS.test(character) && !hasFallback(character) &&
        !draws(face.family, face, character) && !draws(DEFAULT_FONT_FAMILY, face, character);
      if (undrawn) {
        runs.push({ start, length: character.length, style: SYMBOL_STYLE });
        given.add(character);
      }
      start += character.length;
    }
    if (runs.length > 0) graph.updateNode(node.id, { styleRuns: [...node.styleRuns, ...runs] });
  }
  return given;
}

/**
 * A layer that stretches across a frame, where the frame takes that size from its other children, keeps
 * the size an earlier layout gave it: the first, before any text was measured, or one where the text beside
 * it took more lines. The frame then takes that stale size too. Starting the layer from nothing lets the
 * frame take the size of the others, as the design says. A frame in an instance is left to its component.
 * Returns whether a layer lost its width.
 */
function resetStretched(graph) {
  let narrowed = false;
  for (const frame of graph.nodes.values()) {
    if (!isStackLayout(frame.layoutMode) || frame.counterAxisSizing !== "HUG" || findInstanceAncestor(graph, frame.id)) continue;
    const inFlow = flowChildren(graph, frame);
    const stretched = inFlow.filter((child) => child.layoutAlignSelf === "STRETCH" && child.type !== "TEXT");
    // With nothing else in the frame, the stretched layers' own size is the only one there is.
    if (stretched.length === inFlow.length) continue;
    const across = frame.layoutMode === "HORIZONTAL" ? "height" : "width";
    for (const child of stretched) graph.updateNode(child.id, { [across]: 0 });
    narrowed ||= across === "width" && stretched.length > 0;
  }
  return narrowed;
}

const SIDES = ["top", "right", "bottom", "left"];

/** The layers that fill their whole box. */
const BOXES = new Set(["FRAME", "RECTANGLE", "COMPONENT", "INSTANCE"]);

/** The fill on top, when nothing shows through it. */
const opaqueFill = (node) => node.fills.findLast((fill) => fill.visible && fill.opacity >= 1 && (fill.type !== "SOLID" || fill.color.a >= 1));

const sameColor = (a, b) =>
  a.type === "SOLID" && b.type === "SOLID" && ["r", "g", "b"].every((part) => Math.abs(a.color[part] - b.color[part]) < 1 / 510);

const borderOf = (frame) => frame.strokes.find((paint) => paint.visible);

/** The width of a frame's inner border on each side, if it has one. A border outside the frame is under no layer of it. */
function borderWidths(frame) {
  const stroke = borderOf(frame);
  if (!BOXES.has(frame.type) || !frame.visible || stroke?.align !== "INSIDE" || !(stroke.opacity > 0)) return null;
  const [top, right, bottom, left] = strokeSideWeights(frame, stroke);
  return { top, right, bottom, left };
}

const overlap = (a, b) => {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - left;
  const height = Math.min(a.y + a.height, b.y + b.height) - top;
  return width > 0 && height > 0 ? { x: left, y: top, width, height } : null;
};

/**
 * The part still seen of every opaque box under `node`, placed from the corner of the frame that asks.
 * The border shows through a layer that is not fully opaque, and through everything inside it.
 */
function* opaqueBoxes(graph, node, origin, clip) {
  for (const child of graph.getChildren(node.id)) {
    if (!child.visible || child.rotation || child.opacity < 1) continue;
    const box = { x: origin.x + child.x, y: origin.y + child.y, width: child.width, height: child.height };
    const seen = clip ? overlap(box, clip) : box;
    if (!seen) continue;
    const fill = BOXES.has(child.type) && opaqueFill(child);
    if (fill) yield { ...seen, fill };
    yield* opaqueBoxes(graph, child, box, child.clipsContent ? seen : clip);
  }
}

/**
 * How many px of each side of a frame's inner border lie under the frame's own opaque layers, with the
 * length of the side, or nothing when no part does. OpenPencil draws a frame's border first and its layers
 * on top of it, while the app draws a border around its content. A side is measured between its corners,
 * which belong to the sides next to it. Two things hide nothing and do not count: a layer in the border's
 * own color, and a piece no longer than the border is wide, where a divider ends on it.
 */
function hiddenBorder(graph, frame) {
  const widths = borderWidths(frame);
  if (!widths) return null;
  const whole = { x: 0, y: 0, width: frame.width, height: frame.height };
  const stroke = borderOf(frame);
  const boxes = [...opaqueBoxes(graph, frame, whole, frame.clipsContent ? whole : null)].filter((box) => !sameColor(box.fill, stroke));
  const sides = {};
  for (const side of SIDES) {
    const across = side === "top" || side === "bottom";
    const [along, length, thickness] = across ? ["x", "width", "height"] : ["y", "height", "width"];
    const [from, to] = across ? [widths.left, frame.width - widths.right] : [widths.top, frame.height - widths.bottom];
    const strip = { ...whole, [thickness]: widths[side] };
    if (side === "bottom") strip.y = frame.height - widths.bottom;
    if (side === "right") strip.x = frame.width - widths.right;
    const pieces = boxes
      .map((box) => overlap(box, strip))
      .filter((piece) => piece && piece[thickness] >= widths[side] / 2)
      .map((piece) => [Math.max(piece[along], from), Math.min(piece[along] + piece[length], to)])
      .sort((a, b) => a[0] - b[0]);
    const runs = [];
    for (const [start, end] of pieces) {
      const last = runs.at(-1);
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else runs.push([start, end]);
    }
    const long = runs.map(([start, end]) => end - start).filter((run) => run > widths[side]);
    const drawn = widths[side] > 0 && to > from;
    sides[side] = { hidden: drawn ? long.reduce((sum, run) => sum + run, 0) : 0, length: to - from };
  }
  return SIDES.some((side) => sides[side].hidden > 0) ? sides : null;
}

/** The same as a part of each side, from 0 to 1. */
export function coveredBorder(graph, frame) {
  const sides = hiddenBorder(graph, frame);
  return sides && Object.fromEntries(SIDES.map((side) => [side, sides[side].hidden / (sides[side].length || 1)]));
}

/** Whether a side as long as `length` is covered whole. Layers placed at fractions of a px leave the sum a hair short of it. */
const isWhole = ({ hidden }, length) => hidden > 0 && hidden >= length - 0.01;

/** Whether a whole side is covered. */
const hidesWholeSide = (sides) => SIDES.some((side) => isWhole(sides[side], sides[side].length));

const hiddenBorders = (graph) =>
  [...graph.nodes.values()].flatMap((frame) => {
    const sides = hiddenBorder(graph, frame);
    return sides ? [{ frame, sides }] : [];
  });

/** The frames with a whole side of their border under their own layers. */
export const wholeSidesHidden = (graph) => hiddenBorders(graph).filter(({ sides }) => hidesWholeSide(sides)).map(({ frame }) => frame);

const SHARED = new Set(["COMPONENT", "COMPONENT_SET", "INSTANCE"]);
/** Whether the layer is a component or an instance, or inside one. */
const isShared = (graph, node) => Boolean(graph.closest(node.id, (at) => SHARED.has(at.type)));

/**
 * Moves a frame's border to a layer of its own on top of the others, so it is drawn once. The layer keeps
 * the frame's size when the frame is resized, and the frame's layers go back to where the design puts them.
 */
function drawBorderOnTop(graph, frame) {
  const ofBorder = ([field]) => field.startsWith("strokes/");
  const bound = Object.entries(frame.boundVariables);
  const layer = graph.createNode("RECTANGLE", frame.id, {
    ...Object.fromEntries([...STROKE_FIELDS, ...CORNER_FIELDS].map((field) => [field, structuredClone(frame[field])])),
    name: "Border",
    x: 0,
    y: 0,
    width: frame.width,
    height: frame.height,
    fills: [],
    strokes: structuredClone(frame.strokes),
    boundVariables: Object.fromEntries(bound.filter(ofBorder)),
    horizontalConstraint: "STRETCH",
    verticalConstraint: "STRETCH",
    ...(isStackLayout(frame.layoutMode) ? { layoutPositioning: "ABSOLUTE" } : {}),
  });
  if (!borderLayers.has(graph)) borderLayers.set(graph, new Set());
  borderLayers.get(graph).add(layer.id);
  const kept = Object.fromEntries(bound.filter((entry) => !ofBorder(entry)));
  graph.updateNode(frame.id, { strokes: [], boundVariables: kept, strokesIncludedInLayout: false });
}

/** An instance draws its own copy of a component's layers, which a repair of the border would not reach. */
function refuseShared(graph, frames) {
  const shared = frames.filter((frame) => isShared(graph, frame)).map((frame) => `${frame.id} (${frame.name})`);
  if (shared.length > 0)
    throw new Error(`The border of ${shared.join(", ")} is covered in a component or an instance, where its repair would miss the copies`);
}

/**
 * Shows the borders that the frame's own layers cover. A frame with auto layout counts its border in its
 * padding, as a CSS border takes room, so its layers start inside the border. Where that uncovers nothing,
 * because the layers are placed by hand, the frame goes back to how it was. Where a whole side is still
 * covered after that, in a frame without auto layout or one whose layers keep their size, the border moves
 * to a layer on top. So does one that was covered whole and is covered as far as before: a frame that fits
 * its content grew by its border, past the layer placed by hand over the side. A side covered in part
 * stays as it is.
 */
function showBorders(graph) {
  const before = hiddenBorders(graph);
  if (before.length === 0) return;
  refuseShared(graph, before.map(({ frame }) => frame));
  const flowing = before.filter(({ frame }) => isStackLayout(frame.layoutMode));
  for (const { frame } of flowing) graph.updateNode(frame.id, { strokesIncludedInLayout: true });
  layOut(graph);
  const unhelped = flowing.filter(({ frame, sides }) => {
    const now = hiddenBorder(graph, frame);
    return now && SIDES.every((side) => now[side].hidden > sides[side].hidden - 0.01);
  });
  for (const { frame } of unhelped) graph.updateNode(frame.id, { strokesIncludedInLayout: false });
  if (unhelped.length > 0) layOut(graph);
  const outgrown = flowing.filter(({ frame, sides }) => {
    const now = hiddenBorder(graph, frame);
    return now && SIDES.some((side) => isWhole(sides[side], sides[side].length) && isWhole(now[side], sides[side].length));
  });
  const still = [...new Set([...wholeSidesHidden(graph), ...outgrown.map(({ frame }) => frame)])];
  refuseShared(graph, still);
  for (const frame of still) drawBorderOnTop(graph, frame);
  if (still.length > 0) layOut(graph);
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
  // The order below matters. Measuring loads the fonts, which tells what they draw. The symbol font changes
  // what the text measures, the layout needs those sizes, and the borders need every layer in its place.
  let status = await measureDocumentText(graph);
  const symbols = giveSymbolFont(graph);
  // Loads the symbol font. One that does not load is among the missing fonts below, and draws no symbol.
  if (symbols.size > 0) status = await measureDocumentText(graph);
  const loaded = fontManager.isStyleLoaded(SYMBOL_FONT, "Regular");
  const characters = [...symbols].filter((character) => !loaded || !has(SYMBOL_FONT, "Regular", character));
  layOut(graph);
  showBorders(graph);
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
