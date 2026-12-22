import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

  it("writes what each note says, and fails when a written file has lost it", async () => {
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
      instances: 2,
    };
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

  it("fails when a frame is missing from the map", async () => {
    await expect(convertChanged((_, m) => delete m.frames.scrDark)).rejects.toThrow(/scrDark .*missing from the frame map/);
  });

  it("fails when a frame uses a theme that would be dropped", async () => {
    await expect(convertChanged((d) => (d.children[1].theme.Accent = "Blue"))).rejects.toThrow(/scrLight .*Accent: Blue/);
  });

  it("fails when an image can't be read and isn't a known gap", async () => {
    const image = { type: "image", url: "nowhere.png", mode: "fill" };
    await mkdir(join(root, "changed"), { recursive: true });
    await writeFile(join(root, "changed/mapping.json"), "{}");
    await expect(convertChanged((d) => (d.children[1].fill = image))).rejects.toThrow(/images nowhere\.png/);
    // Without it, upload.mjs can't send what the failed run left behind.
    await expect(readFile(join(root, "changed/mapping.json"))).rejects.toThrow(/ENOENT/);
  });

  it("fails when the reader would leave out an image or icon without asking for it", async () => {
    const image = (url) => ({ type: "image", url, mode: "fill" });
    const icon = { type: "icon", width: 16, height: 16, icon: "star", fill: "#000000" };
    const change = (doc) => {
      const [, light, dark] = doc.children;
      light.fill = image("https://example.com/remote.png");
      light.children[0].descendants.kitLabel.fill = [image("../outside.png")];
      dark.stroke = image("/absolute.png");
      dark.children[0].descendants = { kitIcon: { library: "No Such Set" } };
      dark.children.push({ ...icon, id: "bare" });
    };
    const error = await convertChanged(change).catch((e) => e.message);
    for (const gap of ["images https://example.com/remote.png", "images ../outside.png", "images /absolute.png"])
      expect(error).toContain(`Screens: ${gap}`);
    for (const gap of ['icons from set "No Such Set"', 'icons from set "none"']) expect(error).toContain(`Screens: ${gap}`);
  });
});
