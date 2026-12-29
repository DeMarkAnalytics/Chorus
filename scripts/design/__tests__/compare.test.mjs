import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { readList } from "../lib/export.mjs";
import { repo } from "../lib/report.mjs";
import { skipWithoutOpenPencil } from "./helpers.mjs";

const color = (r, g, b) => ({ r, g, b, a: 1 });
const solid = (paint) => ({ type: "SOLID", color: paint, opacity: 1, visible: true });
/** A paint that shows `bytes`, stored in the document under their hash as the editor does. */
const picture = (graph, bytes) => {
  const imageHash = createHash("sha1").update(bytes).digest("hex");
  graph.images.set(imageHash, bytes);
  return { type: "IMAGE", imageHash, imageScaleMode: "FILL", opacity: 1, visible: true, color: color(0, 0, 0) };
};

describe.skipIf(skipWithoutOpenPencil)("sameDesign", { timeout: 60_000 }, () => {
  let sameDesign;
  let io;
  let populateAllFigPages;
  let original;
  beforeAll(async () => {
    ({ sameDesign } = await import("../lib/compare.mjs"));
    const { BUILTIN_IO_FORMATS, IORegistry } = await import("@open-pencil/core/io");
    ({ populateAllFigPages } = await import("@open-pencil/core/io/formats/fig"));
    const { SceneGraph } = await import("@open-pencil/scene-graph");
    io = new IORegistry(BUILTIN_IO_FORMATS);
    const graph = new SceneGraph();
    const [page] = graph.getPages();
    const { id: modes } = graph.createCollection("Mode");
    graph.createVariable("accent", "COLOR", modes, color(1, 0, 0));
    const pluginData = ["one", "two", "three"].map((key) => ({ pluginId: "test", key, value: key }));
    const frame = graph.createNode("FRAME", page.id, { name: "Card", x: 10, y: 20, width: 200, height: 100, pluginData });
    graph.createNode("TEXT", frame.id, { name: "Label", text: "Save", width: 80, height: 20, fills: [solid(color(0, 0, 0))] });
    graph.createNode("RECTANGLE", frame.id, { name: "Photo", width: 50, height: 50, fills: [picture(graph, new Uint8Array([1, 2, 3]))] });
    original = await write(graph);
  }, 60_000);

  const write = async (graph) => (await io.writeDocument("fig", graph, { renderThumbnail: false })).data;
  /** `original` opened, changed by `edit` and saved again. */
  const edited = async (edit) => {
    const { graph } = await io.readDocument({ name: "card.fig", data: original.slice() });
    populateAllFigPages(graph);
    edit(graph, (name) => [...graph.getAllNodes()].find((node) => node.name === name));
    return write(graph);
  };
  const withPluginData = (change) =>
    edited((graph, layer) => graph.updateNode(layer("Card").id, { pluginData: change(layer("Card").pluginData) }));

  it("ignores the order of a layer's plugin data", async () => {
    const saved = await withPluginData((entries) => entries.toReversed());
    expect(Buffer.compare(saved, original)).not.toBe(0);
    expect(await sameDesign(Buffer.from(original), saved)).toBe(true);
  });

  it("sees a plugin data entry that changed, went away, or no longer comes first of its key", async () => {
    const changed = await withPluginData(([first, ...rest]) => [{ ...first, value: "other" }, ...rest]);
    expect(await sameDesign(original, changed)).toBe(false);
    expect(await sameDesign(original, await withPluginData((entries) => entries.slice(1)))).toBe(false);
    const twice = (values) => withPluginData((entries) => [...entries, ...values.map((value) => ({ pluginId: "test", key: "twice", value }))]);
    expect(await sameDesign(await twice(["a", "b"]), await twice(["b", "a"]))).toBe(false);
  });

  it("ignores the preview and what meta.json says about it", async () => {
    const { unzipSync, zipSync } = await import("fflate");
    const files = unzipSync(original);
    const saved = zipSync({ ...files, "thumbnail.png": new Uint8Array([9]), "meta.json": new TextEncoder().encode("{}") });
    expect(await sameDesign(original, saved)).toBe(true);
  });

  const changes = {
    "a layer that was added": (graph, layer) => graph.createNode("RECTANGLE", layer("Card").id, { name: "New" }),
    "a layer that was removed": (graph, layer) => graph.deleteNode(layer("Photo").id),
    "a layer that was renamed": (graph, layer) => graph.updateNode(layer("Card").id, { name: "Panel" }),
    "a changed text": (graph, layer) => graph.updateNode(layer("Label").id, { text: "Send" }),
    "a changed color": (graph, layer) => graph.updateNode(layer("Label").id, { fills: [solid(color(0, 0, 1))] }),
    "another picture": (graph, layer) => graph.updateNode(layer("Photo").id, { fills: [picture(graph, new Uint8Array([4, 5, 6]))] }),
    "a changed variable": (graph) => {
      const [variable] = graph.variables.values();
      const [mode] = Object.keys(variable.valuesByMode);
      graph.addVariable({ ...variable, valuesByMode: { [mode]: color(0, 1, 0) } });
    },
    "a changed position": (graph, layer) => graph.updateNode(layer("Card").id, { x: 11 }),
  };
  it.each(Object.entries(changes))("sees %s", async (_, change) => {
    expect(await sameDesign(original, await edited(change))).toBe(false);
  });

  it("sees a picture whose bytes changed under the same name", async () => {
    const { unzipSync, zipSync } = await import("fflate");
    const files = unzipSync(original);
    const [name] = Object.keys(files).filter((file) => file.startsWith("images/"));
    expect(await sameDesign(original, zipSync({ ...files, [name]: new Uint8Array([7]) }))).toBe(false);
  });

  it("finds each copy in the repo the same as itself, and different from the next one", async () => {
    const { documents } = await readList(join(repo, "docs/design/documents.json"));
    const copied = documents.filter((d) => d.copiedAt);
    const copies = await Promise.all(copied.map((d) => readFile(join(repo, "docs/design", d.file))));
    for (const [index, copy] of copies.entries()) {
      // As in the export: the copy is read as a Buffer, and the download is a Uint8Array.
      expect(await sameDesign(copy, new Uint8Array(copy)), copied[index].file).toBe(true);
      expect(await sameDesign(copy, new Uint8Array(copies[(index + 1) % copies.length])), copied[index].file).toBe(false);
    }
  });

  it("says which file can't be read", async () => {
    const broken = new TextEncoder().encode("not a design");
    await expect(sameDesign(broken, original)).rejects.toThrow("the copy in the repo can't be read");
    await expect(sameDesign(original, broken)).rejects.toThrow("the saved version can't be read");
    await expect(sameDesign(original, original.slice(0, original.length / 2))).rejects.toThrow("the saved version can't be read");
  });
});
