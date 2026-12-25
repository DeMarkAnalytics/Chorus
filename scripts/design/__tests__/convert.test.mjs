import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fixture, skipWithoutOpenPencil } from "./helpers.mjs";

describe.skipIf(skipWithoutOpenPencil)("convertDesign", { timeout: 120_000 }, () => {
  let root;
  let convertDesign;
  let first;
  let second;
  const pen = fixture("small.pen");
  const map = fixture("small-map.json");
  const json = async (path) => JSON.parse(await readFile(path, "utf8"));

  beforeAll(async () => {
    ({ convertDesign } = await import("../convert.mjs"));
    root = await mkdtemp(join(tmpdir(), "design-convert-"));
    first = await convertDesign({ pen, map, out: join(root, "first") });
    second = await convertChanged(nextVersion, { previousRevisionId: first.mapping.library.revisionId, name: "second" });
  }, 240_000);
  afterAll(() => rm(root, { recursive: true, force: true }));

  /** The design file later: a new variable, a new first layer in Chip, a component that uses Chip, a Chip outside any frame, and a note in a screen. */
  const nextVersion = (doc, { frames }) => {
    doc.variables = { added: { type: "number", value: 1 }, ...doc.variables };
    const [chip, light] = doc.children;
    chip.children.unshift({ ...chip.children[0], id: "kitPrefix", name: "Prefix", content: "New" });
    const inner = { type: "ref", id: "cardChip", ref: "kitChip", descendants: { kitLabel: { content: "Inner" } } };
    doc.children.unshift({ type: "frame", id: "kitCard", name: "Card", reusable: true, width: 100, height: 40, children: [inner] });
    frames.kitCard = { name: "Card", area: "ui-kit", action: "move" };
    light.children.push({ type: "ref", id: "card", ref: "kitCard", x: 100, y: 10 });
    doc.children.push({ type: "ref", id: "loose", ref: "kitChip", x: 600, y: 300 });
    frames.loose = { name: "Chip", area: "screens", action: "move" };
    light.children.push({ type: "note", id: "inside", name: "Inside", width: 80, content: "In a screen" });
  };

  it("writes a file per area, the kit and the ID mapping", async () => {
    const mapping = await json(join(root, "first/mapping.json"));
    expect(mapping.documents.map((d) => d.file)).toEqual(["ui-kit.fig", "screens.fig", "plain.fig"]);
    for (const { file } of mapping.documents) expect((await readFile(join(root, "first", file))).length).toBeGreaterThan(0);
    expect(Object.keys(mapping.frames).sort()).toEqual(["kitChip", "note1", "plain", "scrDark", "scrLight"]);
    expect(mapping.frames.scrDark).toMatchObject({ name: "Screen — Dark", area: "screens" });
  });

  it("reports layers, and links every instance and variable to the kit", () => {
    const screens = first.mapping.documents.find((d) => d.area === "screens");
    expect(screens).toMatchObject({ kitInstances: 2, notes: 1 });
    expect(screens.layers).toBeGreaterThan(6);
    expect(screens.variableReferences).toBeGreaterThan(0);
  });

  it("shows kit instances in the screen's own mode with their own changes, and only Light and Dark exist", async () => {
    const { readFig } = await import("../lib/openpencil.mjs");
    const graph = await readFig(join(root, "first/screens.fig"));
    const modes = [...graph.variableCollections.values()].map((c) => c.modes.map((m) => m.name));
    expect(modes).toEqual([["Light", "Dark"]]);
    const hex = ({ r, g, b }) => [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
    const chip = (frame) => {
      const { frameId } = first.mapping.frames[frame];
      const found = graph.getChildren(frameId).find((n) => n.type === "INSTANCE");
      return [hex(found.fills[0].color), graph.getNode(found.childIds[0]).text, found.strokes[0].weight];
    };
    expect(chip("scrLight")).toEqual(["c67a52", "One", 3]);
    expect(chip("scrDark")).toEqual(["c47447", "Chip", 1]);
  });

  it("subscribes every area to its kit version, even one that uses only variables", async () => {
    const { readFig } = await import("../lib/openpencil.mjs");
    const { readPublication } = await import("../lib/kit.mjs");
    const { revisionId } = first.mapping.library;
    for (const file of ["first/screens.fig", "first/plain.fig"]) {
      const { enabledLibraries } = await readFig(join(root, file));
      expect(enabledLibraries.get("chorus-ui-kit")).toMatchObject({ revisionId, enabled: true });
    }
    expect(readPublication(await readFig(join(root, "first/ui-kit.fig")))).toMatchObject({ revisionId });
  });

  it("gives the same kit version and frame IDs when run again", async () => {
    const again = await convertDesign({ pen, map, out: join(root, "again") });
    expect(again.mapping.library.revisionId).toBe(first.mapping.library.revisionId);
    expect(again.mapping.frames).toEqual(first.mapping.frames);
  });

  it("keeps the kit's variable IDs when the design file changes, so areas can follow the new version", async () => {
    const ids = async (folder) =>
      Object.fromEntries([...(await revisionOf(folder)).graph.variables.values()].map((v) => [v.name, v.id]));
    expect(second.mapping.library.revisionId).not.toBe(first.mapping.library.revisionId);
    expect(await ids("second")).toMatchObject(await ids("first"));
  });

  it("keeps an instance's own text on its layer when an area takes a kit version with new layers", async () => {
    const { readFig } = await import("../lib/openpencil.mjs");
    const { updateLibraryDefinitions } = await import("@open-pencil/core/library");
    const graph = await readFig(join(root, "first/screens.fig"));
    updateLibraryDefinitions(graph, await revisionOf("second"));
    const chip = graph.getChildren(first.mapping.frames.scrLight.frameId).find((n) => n.type === "INSTANCE");
    expect(graph.getChildren(chip.id).map((n) => [n.name, n.text])).toEqual([
      ["Prefix", "New"],
      ["Label", "One"],
    ]);
  });

  it("numbers icon components by name, whatever order the reader made them in", async () => {
    const { SceneGraph } = await import("@open-pencil/scene-graph");
    const { stabiliseLayerIds } = await import("../lib/kit.mjs");
    const idsFrom = (start) => {
      const graph = new SceneGraph();
      const icon = graph.createNode("COMPONENT", graph.getPages()[0].id, { name: "lucide/plus/14x14" }, `9:${start}`);
      graph.createNode("VECTOR", icon.id, { name: "path" }, `9:${start + 1}`);
      stabiliseLayerIds(graph);
      return graph.getPages().flatMap((page) => graph.flattenTree(page.id).map(({ node }) => node.id));
    };
    expect(idsFrom(1)).toHaveLength(2);
    expect(idsFrom(1)).toEqual(idsFrom(50));
  });

  it("keeps what a kit component changes on a component inside it", async () => {
    const { readFig } = await import("../lib/openpencil.mjs");
    for (const [file, frame] of [["ui-kit", "kitCard"], ["screens", "scrLight"]]) {
      const graph = await readFig(join(root, `second/${file}.fig`));
      const layers = graph.flattenTree(second.mapping.frames[frame].frameId).map(({ node }) => node);
      expect(layers.filter((n) => n.name === "Label").map((n) => n.text)).toContain("Inner");
    }
  });

  it("counts an instance of a component that uses another one once, and one outside any frame", () => {
    expect(second.mapping.documents.find((d) => d.area === "screens")).toMatchObject({ kitInstances: 4, notes: 2 });
  });

  it("writes what each note says, and fails when a written file has lost it or hides a whole side of a border", async () => {
    const { readFig, writeFig } = await import("../lib/openpencil.mjs");
    const { verify } = await import("../lib/verify.mjs");
    const doc = await json(pen);
    const { id, content: text } = doc.children.find((node) => node.type === "note");
    const output = join(root, "blank.fig");
    const graph = await readFig(join(root, "first/screens.fig"));
    const layer = graph.getChildren(first.mapping.frames[id].frameId)[0];
    expect(layer.text).toBe(text);

    const job = {
      output,
      itemIds: ["scrLight", "scrDark", id],
      notes: [{ id, name: "Why", text }],
      variables: doc.variables,
      defaultTheme: { Mode: "Light", Accent: "Clay" },
      kitComponentNames: ["Chip"],
      instanceIds: ["chipL", "chipD"],
    };
    await writeFig(graph, output);
    await expect(verify(job)).resolves.toMatchObject({ kitInstances: 2 });
    await expect(verify({ ...job, kitComponentNames: [] })).rejects.toThrow(/0 of 2 component instances use the kit/);
    // A border the repair did not reach: a layer over the whole top side of it.
    const screen = graph.getNode(first.mapping.frames.scrLight.frameId);
    const black = { type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true };
    graph.updateNode(screen.id, { strokes: [{ ...black, weight: 1, align: "INSIDE" }] });
    const cover = graph.createNode("RECTANGLE", screen.id, { name: "cover", x: 0, y: 0, width: screen.width, height: 5, fills: [{ ...black, color: { r: 1, g: 0, b: 0, a: 1 } }], layoutPositioning: "ABSOLUTE" });
    await writeFig(graph, output);
    await expect(verify(job)).rejects.toThrow(/whole side of the border is under the frame's own layers: scrLight \(/);
    graph.deleteNode(cover.id);
    await writeFig(graph, output);
    await expect(verify(job)).resolves.toMatchObject({ kitInstances: 2 });
    graph.updateNode(layer.id, { text: "" });
    await writeFig(graph, output);
    await expect(verify(job)).rejects.toThrow(/Note text was lost or changed[\s\S]*note1/);
  });

  it("leaves the design file unchanged", async () => {
    const { createHash } = await import("node:crypto");
    const sha256 = createHash("sha256").update(await readFile(pen)).digest("hex");
    expect(first.mapping.source.sha256).toBe(sha256);
  });

  const revisionOf = async (folder) => {
    const { decodeRevision } = await import("../lib/kit.mjs");
    return decodeRevision(await readFile(join(root, folder, "ui-kit.library.json"), "utf8"));
  };

  const convertChanged = async (change, { name = "changed", ...options } = {}) => {
    const doc = await json(pen);
    const frames = await json(map);
    change(doc, frames);
    const at = (extension) => join(root, `${name}${extension}`);
    await writeFile(at(".pen"), JSON.stringify(doc));
    await writeFile(at(".json"), JSON.stringify(frames));
    return convertDesign({ pen: at(".pen"), map: at(".json"), out: at(""), ...options });
  };
  /** Adds a top-level frame that moves to the screens. */
  const asScreen = (frame) => (doc, { frames }) => {
    doc.children.push(frame);
    frames[frame.id] = { name: frame.name, area: "screens", action: "move" };
  };
  const layersByName = (graph, frameId) => Object.fromEntries(graph.flattenTree(frameId).map(({ node }) => [node.name, node]));
  const text = (id, content, more = {}) => ({ type: "text", id, name: id, content, fontFamily: "Inter", fontSize: 12, fill: "#000000", ...more });

  it("draws what the .pen reader leaves out: lines, underlines, and symbols the fonts lack", async () => {
    const { readFig, SYMBOL_FONT } = await import("../lib/openpencil.mjs");
    const edge = { type: "line", id: "edge", name: "edge", x: 20, y: 40, width: 0, height: 30, stroke: "#C67A52", strokeWidth: 2, strokeAlignment: "inner" };
    // Nothing else here asks for weight 600, so Inter is not loaded in it.
    const bold = text("bold", "▸ Bold", { fontFamily: "IBM Plex Sans", fontWeight: "600" });
    const added = [edge, text("link", "Open", { underline: true }), text("more", "▸ More ✓"), text("plain", "More"), text("han", "中文，"), bold, text("sign", "⚠️ 1️⃣")];
    const { mapping } = await convertChanged((doc) => doc.children[1].children.push(...added), { name: "repaired" });
    expect(mapping.documents.find((d) => d.area === "screens").missing.characters).toEqual([]);

    const graph = await readFig(join(root, "repaired/screens.fig"));
    const layers = layersByName(graph, mapping.frames.scrLight.frameId);
    expect(layers.edge).toMatchObject({ type: "LINE", width: 0, height: 30, strokeAlign: "CENTER" });
    expect(layers.edge.strokes).toMatchObject([{ align: "CENTER", weight: 2 }]);
    expect(layers.link.textDecoration).toBe("UNDERLINE");
    expect(layers.plain).toMatchObject({ textDecoration: "NONE", styleRuns: [] });
    // Only ▸: Inter draws ✓, and OpenPencil finds a font for Chinese by itself.
    expect(layers.more.styleRuns).toMatchObject([{ start: 0, length: 1, style: { fontFamily: SYMBOL_FONT } }]);
    expect(layers.han.styleRuns).toEqual([]);
    expect(layers.more.height).toBe(layers.plain.height);
    // A family draws in the weight it has loaded nearest to the one asked for, and neither font has ▸ in any.
    expect(layers.bold.styleRuns).toMatchObject([{ start: 0, length: 1, style: { fontFamily: SYMBOL_FONT } }]);
    // The selector and the keycap after an emoji or a digit have no shape of their own.
    expect(layers.sign.styleRuns).toEqual([]);
    // The scripts OpenPencil finds a font for by itself. A new one must be added to hasFallback.
    const { fontFallbackManifest } = await import("@open-pencil/core/text");
    expect([...new Set(Object.keys(fontFallbackManifest()).map((script) => script.split("-")[0]))].sort()).toEqual(["arabic", "cjk"]);
  });

  it("reports every symbol when the symbol font does not load", async () => {
    const { readPen, SYMBOL_FONT } = await import("../lib/openpencil.mjs");
    const { fontManager } = await import("@open-pencil/core/text");
    const isLoaded = fontManager.isStyleLoaded.bind(fontManager);
    const spy = vi.spyOn(fontManager, "isStyleLoaded").mockImplementation((family, style) => family !== SYMBOL_FONT && isLoaded(family, style));
    try {
      const doc = await json(pen);
      doc.children[1].children.push(text("more", "▸ More ✓"));
      const { missing } = await readPen(doc, dirname(pen));
      expect(missing.characters).toEqual(["▸"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("fails when no font draws a character, or a line is where its repair can't reach", async () => {
    await expect(convertChanged((doc) => doc.children[1].children.push(text("glyph", "𓀀")))).rejects.toThrow(/Screens: characters 𓀀/);
    const edge = { type: "line", id: "edge", width: 10, height: 0, stroke: "#000000", strokeWidth: 1 };
    await expect(convertChanged((doc) => doc.children[0].children.push(edge))).rejects.toThrow(/line edge is in a component/);
    // An instance that underlines its own copy of the component's text names only the change.
    const underlined = (doc) => (doc.children[1].children.find((layer) => layer.id === "chipL").descendants = { kitLabel: { underline: true } });
    await expect(convertChanged(underlined)).rejects.toThrow(/text kitLabel is in a component or an instance/);
    // OpenPencil holds one decoration per text, so one of two would be lost.
    const both = text("both", "Both", { underline: true, strikethrough: true });
    await expect(convertChanged((doc) => doc.children[1].children.push(both))).rejects.toThrow(/text both has an underline and a strikethrough/);
  });

  it("sizes a panel that fills a frame with no height, and a bar stretched along a row, by the content beside them", async () => {
    const { readFig } = await import("../lib/openpencil.mjs");
    const words = text("words", "Several words that wrap over a few lines here.", { width: "fill_container", textGrowth: "fixed-width" });
    const bar = { type: "frame", id: "bar2", name: "bar", width: 3, height: "fill_container", fill: "#C67A52" };
    const column = { type: "frame", id: "column", name: "column", width: "fill_container", layout: "vertical", children: [words] };
    const row = { type: "frame", id: "row", name: "row", width: "fill_container", gap: 8, children: [bar, column] };
    const tall = { type: "rectangle", id: "tall", name: "tall", width: 50, height: 260, fill: "#000000" };
    const body = { type: "frame", id: "body", name: "body", width: "fill_container", height: "fill_container", layout: "vertical", children: [tall, row] };
    const panel = { type: "frame", id: "panel", name: "Panel", x: 900, y: 200, width: 120, layout: "vertical", fill: "#FFFFFF", children: [body] };
    const { mapping } = await convertChanged(asScreen(panel), { name: "panel" });
    const graph = await readFig(join(root, "panel/screens.fig"));
    const { frameId } = mapping.frames.panel;
    const layers = layersByName(graph, frameId);
    const height = layers.words.height;
    expect(height).toBeGreaterThan(20);
    for (const name of ["column", "bar", "row"]) expect(layers[name].height, name).toBe(height);
    expect(layers.body.height).toBe(260 + height);
    expect(graph.getNode(frameId).height).toBe(layers.body.height);
  });

  /** A document with these frames as the layers of one screen that has no layout of its own. */
  const convertBoxes = async (boxes, name) => {
    const board = { type: "frame", id: "board", name: "Board", x: 900, y: 200, width: 600, height: 300, layout: "none", fill: "#FAF8F4", children: boxes };
    const { mapping } = await convertChanged(asScreen(board), { name });
    const { readFig } = await import("../lib/openpencil.mjs");
    const graph = await readFig(join(root, name, "screens.fig"));
    return { graph, layers: layersByName(graph, mapping.frames.board.frameId) };
  };
  const border = { stroke: "#E5E0D8", strokeWidth: 1, strokeAlignment: "inner" };
  const BORDER_RGB = [229, 224, 216];
  /** The color drawn at a place in a frame, as OpenPencil paints the frame. */
  const painted = async (graph, frame) => {
    const { headlessRenderNodes } = await import("@open-pencil/core/io/formats/raster");
    const { getCanvasKit } = await import("@open-pencil/core/canvaskit");
    const kit = await getCanvasKit();
    const image = kit.MakeImageFromEncoded(await headlessRenderNodes(graph, graph.getPages()[0].id, [frame.id], { scale: 1, format: "PNG" }));
    const [width, height] = [image.width(), image.height()];
    const data = image.readPixels(0, 0, { width, height, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB });
    image.delete();
    expect([width, height], frame.name).toEqual([frame.width, frame.height]);
    return (x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
  };
  const box = (name, rest) => ({ type: "frame", id: name, name, fill: "#FFFFFF", ...rest });
  const place = ({ x, y, width, height }) => ({ x, y, width, height });

  it("counts a border in the frame's padding where the frame's own layers covered it, and only there", async () => {
    const { coveredBorder } = await import("../lib/openpencil.mjs");
    const fills = (name) => box(name, { width: "fill_container", height: "fill_container" });
    const small = (name) => box(name, { width: 40, height: 20, fill: "#C67A52" });
    const rule = { type: "rectangle", id: "rule", name: "rule", width: "fill_container", height: 1, fill: "#000000" };
    const { graph, layers } = await convertBoxes(
      [
        box("card", { ...border, x: 0, y: 0, width: 100, height: 60, layout: "vertical", cornerRadius: 8, clip: true, children: [fills("inCard")] }),
        box("hug", { ...border, x: 120, y: 0, children: [small("inHug")] }),
        box("roomy", { ...border, x: 240, y: 0, padding: 8, children: [small("inRoomy")] }),
        box("topOnly", { ...border, strokeWidth: { top: 1 }, x: 360, y: 0, width: 100, height: 60, layout: "vertical", padding: [12, 0, 0, 0], children: [fills("inTopOnly")] }),
        box("outside", { ...border, strokeAlignment: "outer", x: 480, y: 0, width: 100, height: 60, layout: "vertical", children: [fills("inOutside")] }),
        box("ruled", { ...border, x: 0, y: 100, width: 100, height: 60, layout: "vertical", padding: [20, 0], children: [rule] }),
        box("clear", { ...border, stroke: "#E5E0D800", x: 240, y: 100, width: 100, height: 60, layout: "vertical", children: [fills("inClear")] }),
        box("veiled", { ...border, x: 120, y: 100, width: 100, height: 60, layout: "none", children: [box("veil", { x: 0, y: 0, width: 100, height: 60, opacity: 0.3, children: [small("inVeil")] })] }),
      ],
      "borders",
    );
    expect(layers.card.strokesIncludedInLayout).toBe(true);
    expect(place(layers.card)).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(place(layers.inCard)).toEqual({ x: 1, y: 1, width: 98, height: 58 });
    // A frame that fits its content grows by the border.
    expect(layers.hug.strokesIncludedInLayout).toBe(true);
    expect(place(layers.hug)).toEqual({ x: 120, y: 0, width: 42, height: 22 });
    expect(place(layers.inHug)).toEqual({ x: 1, y: 1, width: 40, height: 20 });
    // Nothing reached these borders: padding keeps the layer off it, there is none on the covered
    // sides, it lies outside the frame, or only a divider ends on it.
    // The border also shows through a layer that is not fully opaque, and through what is inside it.
    // Nor is there anything to show of a border in a fully see-through color, which the reader gives no opacity.
    for (const name of ["roomy", "topOnly", "outside", "ruled", "veiled", "clear"]) expect(layers[name].strokesIncludedInLayout, name).toBe(false);
    expect(place(layers.inClear)).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(place(layers.inRoomy)).toEqual({ x: 8, y: 8, width: 40, height: 20 });
    expect(place(layers.inTopOnly)).toEqual({ x: 0, y: 12, width: 100, height: 48 });
    expect(place(layers.rule)).toEqual({ x: 0, y: 20, width: 100, height: 1 });
    for (const frame of Object.values(layers)) expect(coveredBorder(graph, frame), frame.name).toBeNull();
    expect(Object.keys(layers)).not.toContain("Border");
    // As painted: the border is there on every side of the card, and the layer starts inside it.
    const inCard = await painted(graph, layers.card);
    for (const [x, y] of [[50, 0], [99, 30], [50, 59], [0, 30]]) expect(inCard(x, y), `${x},${y}`).toEqual(BORDER_RGB);
    expect(inCard(50, 30)).toEqual([255, 255, 255]);
  });

  it("moves a border to a layer on top where a whole side stays covered, and leaves a side covered in part", async () => {
    const { coveredBorder } = await import("../lib/openpencil.mjs");
    const sameColorRule = { type: "rectangle", id: "sameColorRule", name: "sameColorRule", x: 0, y: 59, width: 100, height: 1, fill: border.stroke };
    const { graph, layers } = await convertBoxes(
      [
        box("table", { ...border, stroke: "$primary", x: 0, y: 0, width: 100, height: 60, layout: "none", cornerRadius: 6, clip: true, children: [box("rows", { x: 0, y: 0, width: 100, height: 60 })] }),
        box("stack", { ...border, x: 120, y: 0, width: 100, height: 60, layout: "vertical", children: [box("fixed", { width: 100, height: 60 })] }),
        box("partly", { ...border, x: 240, y: 0, width: 100, height: 60, layout: "none", children: [box("badge", { x: 80, y: 0, width: 20, height: 30 })] }),
        box("lined", { ...border, x: 360, y: 0, width: 100, height: 60, layout: "none", children: [sameColorRule] }),
        // Three layers side by side at parts of a px cover the whole top.
        box("thirds", { ...border, x: 480, y: 0, width: 100, height: 60, layout: "none", children: [0, 33.3, 66.7].map((x, i) => box(`third${i}`, { x, y: 0, width: i === 1 ? 33.4 : 33.3, height: 10 })) }),
        // Taking room moves the layer in the flow, but not the pin placed by hand over the top border.
        box("pinned", { ...border, x: 0, y: 100, padding: 8, children: [box("inPinned", { width: 40, height: 20 }), box("pin", { layoutPosition: "absolute", x: 30, y: 0, width: 10, height: 10, fill: "#C67A52" })] }),
      ],
      "border-layers",
    );
    const onTop = (frame) => graph.getChildren(frame.id).at(-1);
    for (const frame of [layers.table, layers.stack]) {
      expect(onTop(frame), frame.name).toMatchObject({ type: "RECTANGLE", name: "Border", x: 0, y: 0, width: 100, height: 60, fills: [] });
      expect(onTop(frame).strokes).toMatchObject([{ weight: 1, align: "INSIDE", visible: true }]);
      expect(onTop(frame)).toMatchObject({ horizontalConstraint: "STRETCH", verticalConstraint: "STRETCH" });
      // Drawn once: the frame's own border is gone, and its layers are where the design puts them.
      expect(frame).toMatchObject({ strokes: [], strokesIncludedInLayout: false });
      expect(place(graph.getChildren(frame.id)[0])).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    }
    expect(onTop(layers.table)).toMatchObject({ cornerRadius: 6, layoutPositioning: "AUTO" });
    // The border keeps following the variable, so it changes with Light and Dark.
    expect(Object.keys(onTop(layers.table).boundVariables)).toEqual(["strokes/0/color"]);
    expect(Object.keys(layers.table.boundVariables)).not.toContain("strokes/0/color");
    // In a frame with auto layout the layer must not take a place in the flow.
    expect(onTop(layers.stack).layoutPositioning).toBe("ABSOLUTE");

    expect(onTop(layers.thirds).name).toBe("Border");
    // As painted: the border layer shows the bottom side that the layer under it covers.
    expect((await painted(graph, layers.stack))(50, 59)).toEqual(BORDER_RGB);

    expect(onTop(layers.partly).name).toBe("badge");
    expect(layers.partly.strokes).toHaveLength(1);
    // OpenPencil paints a frame's border under its layers, which is why any of this is needed: the badge
    // hides the border where it lies on it. If a later version paints the border on top, this fails.
    const inPartly = await painted(graph, layers.partly);
    expect(inPartly(40, 0)).toEqual(BORDER_RGB);
    expect(inPartly(90, 0)).toEqual([255, 255, 255]);
    // A frame the setting does not help goes back to how it was: same size, same place for its layer.
    expect(layers.pinned).toMatchObject({ strokesIncludedInLayout: false, width: 56, height: 36 });
    expect(place(layers.inPinned)).toEqual({ x: 8, y: 8, width: 40, height: 20 });
    expect(coveredBorder(graph, layers.pinned)).toMatchObject({ top: 10 / 54, left: 0 });
    // Measured between the corners: 19 of 98 px along the top, 29 of 58 px down the right side.
    expect(coveredBorder(graph, layers.partly)).toEqual({ top: 19 / 98, right: 0.5, bottom: 0, left: 0 });
    // A layer in the border's own color hides nothing.
    expect(onTop(layers.lined).name).toBe("sameColorRule");
    expect(coveredBorder(graph, layers.lined)).toBeNull();
  });

  it("keeps a stretched bar at the height of the text beside it when a border layer gives the text its width back", async () => {
    const row = (width) =>
      box(`row${width}`, { width: "fill_container", gap: 8, children: [
        box(`bar${width}`, { width: 3, height: "fill_container", fill: "#C67A52" }),
        box(`column${width}`, { width: "fill_container", layout: "vertical", children: [
          text(`words${width}`, "Several words that wrap over a few lines here, and then over a few more.", { width: "fill_container", textGrowth: "fixed-width" }),
        ] }),
      ] });
    // The header is placed by hand, so it still covers the top border when the border takes room.
    const header = (width) => box(`header${width}`, { layoutPosition: "absolute", x: 0, y: 0, width, height: 10 });
    const card = (width, i) =>
      box(`card${width}`, { ...border, x: i * 130, y: 0, width, layout: "vertical", padding: [10, 0, 0, 0], children: [header(width), row(width)] });
    // At 103, 104 and 123 px the text takes one line more while the border takes room; at 110 px it does not.
    const widths = [103, 104, 110, 123];
    // The same text in the width it has while the border takes room, 2 px less, to show it does take another line.
    const narrow = (width, i) => box(`narrow${width}`, { x: i * 130, y: 150, width: width - 2, layout: "vertical", children: [row(`Narrow${width}`)] });
    const { graph, layers } = await convertBoxes([...widths.map(card), ...widths.map(narrow)], "border-wrap");
    for (const width of widths)
      expect(layers[`wordsNarrow${width}`].height > layers[`words${width}`].height, `another line at ${width}`).toBe(width !== 110);
    for (const width of widths) {
      const height = layers[`words${width}`].height;
      expect(graph.getChildren(layers[`card${width}`].id).at(-1).name, width).toBe("Border");
      for (const name of ["column", "bar", "row"]) expect(layers[`${name}${width}`].height, `${name} in ${width}`).toBe(height);
      expect(layers[`card${width}`].height, width).toBe(10 + height);
    }
  });

  it("wraps the text in a layer stretched across a frame at the layer's own width, and sizes a bar beside the text by it", async () => {
    const words = (id) => text(id, "Several words that wrap over a few lines here, and then over a few more.", { width: "fill_container", textGrowth: "fixed-width" });
    const column = (id, rest) => box(`${id}Column`, { layout: "vertical", padding: 4, children: [words(`${id}Words`)], ...rest });
    // A bar stretched along a row beside the text: it takes the height the row has once the text is wrapped.
    const row = (id, rest) =>
      box(`${id}Row`, { gap: 8, children: [box(`${id}Bar`, { width: 3, height: "fill_container", fill: "#C67A52" }), column(`${id}Barred`, { width: "fill_container" })], ...rest });
    const wide = (id) => box(id, { width: 200, height: 10 });
    const { layers } = await convertBoxes(
      [
        // Each frame takes its width from the 200 px layer, and the column or the row stretches across it.
        box("fitted", { x: 0, y: 0, layout: "vertical", children: [wide("wide"), column("stretched", { width: "fill_container" })] }),
        column("fixed", { x: 300, y: 0, width: 200 }),
        box("fittedRow", { x: 0, y: 150, layout: "vertical", children: [wide("wideRow"), row("stretched", { width: "fill_container" })] }),
        row("fixed", { x: 300, y: 150, width: 200 }),
      ],
      "stretched-wrap",
    );
    expect(layers.fixedWords).toMatchObject({ width: 192 });
    expect(layers.fixedWords.height).toBeGreaterThan(20);
    expect(layers.fixedColumn.height).toBe(layers.fixedWords.height + 8);
    for (const part of ["Words", "Column"]) {
      expect(layers[`stretched${part}`].width, part).toBe(layers[`fixed${part}`].width);
      expect(layers[`stretched${part}`].height, part).toBe(layers[`fixed${part}`].height);
    }
    expect(layers.fitted).toMatchObject({ width: 200, height: 10 + layers.fixedColumn.height });
    expect(layers.fixedBarredWords).toMatchObject({ width: 200 - 3 - 8 - 8 });
    expect(layers.fixedRow.height).toBe(layers.fixedBarredWords.height + 8);
    for (const part of ["BarredWords", "BarredColumn", "Bar", "Row"]) {
      expect(layers[`stretched${part}`].width, part).toBe(layers[`fixed${part}`].width);
      expect(layers[`stretched${part}`].height, part).toBe(layers[`fixed${part}`].height);
    }
    expect(layers.stretchedBar.height).toBe(layers.fixedRow.height);
    expect(layers.fittedRow).toMatchObject({ width: 200, height: 10 + layers.fixedRow.height });
  });

  it("wraps that text at the layer's width too in an instance, and in a row whose layers all stretch", async () => {
    const words = (id) => text(id, "Several words that wrap over a few lines here, and then over a few more.", { width: "fill_container", textGrowth: "fixed-width" });
    const column = (id, rest) => box(id, { layout: "vertical", padding: 4, children: [words(`${id}Words`)], ...rest });
    const filling = { width: "fill_container", height: "fill_container" };
    // Both columns stretch along the row, so nothing in it has a height of its own but the text.
    const row = (id, rest) => box(`${id}Row`, { gap: 8, children: [column(`${id}Left`, filling), column(`${id}Right`, filling)], ...rest });
    const barred = box("kitBarred", { reusable: true, width: 200, gap: 8, children: [box("kitBar", { width: 3, height: "fill_container", fill: "#C67A52" }), column("kitText", { width: "fill_container" })] });
    const use = (id, rest) => ({ type: "ref", id, name: id, ref: "kitBarred", ...rest });
    const fitted = (id, child, rest) => box(id, { layout: "vertical", children: [box(`${id}Wide`, { width: 200, height: 10 }), child], ...rest });
    const board = box("board", { x: 900, y: 200, width: 600, height: 300, layout: "none", children: [
      fitted("fittedRow", row("stretched", { width: "fill_container" }), { x: 0, y: 0 }),
      // The same row across a frame with a width of its own, which never starts from nothing.
      fitted("heldFrame", row("held", { width: "fill_container" }), { x: 300, y: 0, width: 200 }),
      fitted("fittedUse", use("stretchedUse", { width: "fill_container" }), { x: 0, y: 150 }),
      use("fixedUse", { x: 300, y: 150 }),
    ] });
    const { mapping } = await convertChanged(
      (doc, map) => {
        doc.children.unshift(barred);
        map.frames.kitBarred = { name: "Barred", area: "ui-kit", action: "move" };
        asScreen(board)(doc, map);
      },
      { name: "stretched-inside" },
    );
    const { readFig } = await import("../lib/openpencil.mjs");
    const graph = await readFig(join(root, "stretched-inside", "screens.fig"));
    const layers = layersByName(graph, mapping.frames.board.frameId);
    const size = ({ width, height }) => ({ width, height });
    expect(layers.heldRow.height).toBeGreaterThan(20);
    expect(layers.heldRow.height).toBeLessThan(300);
    for (const part of ["Row", "Left", "LeftWords", "Right"]) expect(size(layers[`stretched${part}`]), part).toEqual(size(layers[`held${part}`]));
    expect(layers.fittedRow).toMatchObject({ width: 200, height: 10 + layers.heldRow.height });
    expect(layers.fixedUse.height).toBeGreaterThan(20);
    expect(layers.fixedUse.height).toBeLessThan(200);
    expect(size(layers.stretchedUse)).toEqual(size(layers.fixedUse));
    expect(layers.fittedUse).toMatchObject({ width: 200, height: 10 + layers.fixedUse.height });
    // The bar in each instance is as tall as the instance.
    for (const use of [layers.stretchedUse, layers.fixedUse]) expect(graph.getChildren(use.id)[0].height).toBe(use.height);
  });

  it("keeps a border layer at the size of a stretched frame, and gives one to a frame that only grew past the layer over its border", async () => {
    const cover = (name, rest) => box(name, { layoutPosition: "absolute", x: 0, y: 0, fill: "#C67A52", ...rest });
    const { graph, layers } = await convertBoxes(
      [
        // The panel stretches along the row, which takes its height from the 80 px layer.
        box("stretchRow", { x: 0, y: 0, children: [
          box("tall", { width: 20, height: 80 }),
          box("panel", { ...border, width: 100, height: "fill_container", layout: "none", children: [box("lid", { x: 0, y: 0, width: 100, height: 10 })] }),
        ] }),
        // Both fit their content, with a layer placed by hand: over all of the first, across the top of the second.
        box("fit", { ...border, x: 200, y: 0, padding: [8, 12], children: [box("inFit", { width: 40, height: 20 }), cover("over", { width: 64, height: 36 })] }),
        box("headed", { ...border, x: 300, y: 0, layout: "vertical", padding: [12, 0, 0, 0], children: [box("underHead", { width: 80, height: 30 }), cover("head", { width: 80, height: 10 })] }),
      ],
      "border-sizes",
    );
    const onTop = (frame) => graph.getChildren(frame.id).at(-1);
    const sizes = { panel: [100, 80], fit: [64, 36], headed: [80, 42] };
    for (const [name, [width, height]] of Object.entries(sizes)) {
      // The frame is as the design has it, and the border is drawn once, around all of it.
      expect(layers[name], name).toMatchObject({ width, height, strokes: [], strokesIncludedInLayout: false });
      expect(onTop(layers[name]), name).toMatchObject({ name: "Border", x: 0, y: 0, width, height });
      const at = await painted(graph, layers[name]);
      for (const [x, y] of [[width / 2, 0], [width / 2, height - 1], [0, height / 2], [width - 1, height / 2]]) expect(at(x, y), `${name} ${x},${y}`).toEqual(BORDER_RGB);
    }
    expect(place(layers.inFit)).toEqual({ x: 12, y: 8, width: 40, height: 20 });
    expect(place(layers.underHead)).toEqual({ x: 0, y: 12, width: 80, height: 30 });
  });

  it("fails when a covered border is in a component, where the repair would miss the copies", async () => {
    const change = (doc) => {
      doc.children[0].strokeAlignment = "inner";
      doc.children[0].children.push({ type: "rectangle", id: "cover", width: 80, height: 24, fill: "#FF0000" });
    };
    await expect(convertChanged(change)).rejects.toThrow(/border of kitChip \(Chip\) is covered in a component or an instance/);
  });

  it("fails when a frame is missing from the map", async () => {
    await expect(convertChanged((_, m) => delete m.frames.scrDark)).rejects.toThrow(/scrDark .*missing from the frame map/);
  });

  it("fails when a frame uses a theme that would be dropped", async () => {
    await expect(convertChanged((d) => (d.children[1].theme.Accent = "Blue"))).rejects.toThrow(/scrLight .*Accent: Blue/);
  });

  it("fails when an image or icon can't be loaded and isn't a known gap", async () => {
    const image = { type: "image", url: "nowhere.png", mode: "fill" };
    await mkdir(join(root, "changed"), { recursive: true });
    await writeFile(join(root, "changed/mapping.json"), "{}");
    const icon = { type: "icon", id: "noSet", width: 16, height: 16, icon: "star", fill: "#000000" };
    const change = (doc) => {
      doc.children[1].fill = image;
      doc.children[1].children.push(icon);
    };
    await expect(convertChanged(change)).rejects.toThrow(/images nowhere\.png[\s\S]*icons no set:star/);
    // Without it, upload.mjs can't send what the failed run left behind.
    await expect(readFile(join(root, "changed/mapping.json"))).rejects.toThrow(/ENOENT/);
  });

  it("fails when a kit component is no longer one because a screen replaced what is inside it", async () => {
    const change = (doc, maps) => {
      nextVersion(doc, maps);
      doc.children[0].children.push({ type: "frame", id: "slot", name: "Slot", width: 20, height: 20, children: [] });
      const card = doc.children.find((n) => n.id === "scrLight").children.find((n) => n.id === "card");
      card.descendants = { slot: { children: [{ type: "rectangle", id: "own", width: 5, height: 5, fill: "#FF0000" }] } };
    };
    await expect(convertChanged(change)).rejects.toThrow(/no longer instances of a kit component: card/);
  });

  describe("readPen", () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    const missingIn = async (children) => {
      const { defaultIcons } = await import("@open-pencil/core/icons");
      const { readPen } = await import("../lib/openpencil.mjs");
      const path = { vectorNetwork: { vertices: [{ x: 2, y: 2 }, { x: 22, y: 22 }], segments: [], regions: [] }, fills: [], strokes: [], tint: [] };
      const drawn = (name) => [name, { prefix: name.split(":")[0], name, width: 24, height: 24, paths: [path] }];
      const service = vi.spyOn(defaultIcons, "icons");
      service.mockImplementation(async (names) => new Map(names.filter((name) => name !== "lucide:gone").map(drawn)));
      const variables = { set: { type: "string", value: [{ value: "lucide" }, { value: "Nope", theme: { Mode: "Dark" } }] } };
      try {
        return (await readPen({ version: "2.10", themes: { Mode: ["Light", "Dark"] }, variables, children }, root)).missing;
      } finally {
        service.mockRestore();
      }
    };

    it("reports images that were not loaded, and only those", async () => {
      await mkdir(join(root, "my images"), { recursive: true });
      await writeFile(join(root, "my images/a.png"), png);
      const outside = await mkdtemp(join(tmpdir(), "design-outside-"));
      await writeFile(join(outside, "secret.png"), png);
      await symlink(join(outside, "secret.png"), join(root, "link.png"));
      const loaded = ["my%20images/a.png", "my images/a.png", `data:image/png;base64,${png.toString("base64")}`];
      const lost = ["https://example.com/a.png", "/a.png", "../a.png", "nowhere.png", "link.png", "text.png"];
      await writeFile(join(root, "text.png"), "Not an image");
      // The second one is valid base64, but not a picture.
      const corrupt = ["%%%", "AAAA"].map((end) => `data:image/png;base64,${"A".repeat(200)}${end}`);
      const frame = (url, i) => ({ type: "frame", id: `f${i}`, width: 9, height: 9, fill: { type: "image", url, mode: "fill" } });
      const { images } = await missingIn([...loaded, ...lost, ...corrupt].map(frame));
      await rm(outside, { recursive: true });
      expect(images.filter((image) => !image.startsWith("data:")).sort()).toEqual(lost.sort());
      expect(images.filter((image) => /^data:image\/png;base64,A+… \(\w{12}\)$/.test(image))).toHaveLength(2);
    });

    it("reports named icons that came out empty, and only those", async () => {
      const icon = (id, rest) => ({ type: "icon", id, width: 16, height: 16, fill: "#000000", ...rest });
      const use = (id, kitIcon) => ({ type: "ref", id, ref: "kit", descendants: { kitIcon } });
      const { icons } = await missingIn([
        { type: "frame", id: "kit", name: "Icons", reusable: true, width: 20, height: 20, children: [icon("kitIcon", { library: "lucide", icon: "star" })] },
        use("fine", { icon: "house" }),
        use("setOnly", { library: "phosphor" }),
        icon("drawn", { library: "lucide", icon: "star" }),
        icon("unnamed", { library: "lucide" }),
        icon("gone", { library: "lucide", icon: "gone" }),
        icon("noSet", { icon: "star" }),
        icon("unknownSet", { library: "No Such Set", icon: "star" }),
        { type: "frame", id: "dark", theme: { Mode: "Dark" }, children: [icon("bySet", { library: "$set", icon: "star" })] },
      ]);
      expect(icons.sort()).toEqual(["$set:star", "No Such Set:star", "lucide:gone", "no set:star", "phosphor:star"]);
    });
  });
});
