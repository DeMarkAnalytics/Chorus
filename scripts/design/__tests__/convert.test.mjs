import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fixture, skipWithoutOpenPencil } from "./helpers.mjs";

describe.skipIf(skipWithoutOpenPencil)("convertDesign", () => {
  let root;
  let convertDesign;
  let first;
  const pen = fixture("small.pen");
  const map = fixture("small-map.json");
  const json = async (path) => JSON.parse(await readFile(path, "utf8"));

  beforeAll(async () => {
    ({ convertDesign } = await import("../convert.mjs"));
    root = await mkdtemp(join(tmpdir(), "design-convert-"));
    first = await convertDesign({ pen, map, out: join(root, "first") });
  }, 120_000);
  afterAll(() => rm(root, { recursive: true, force: true }));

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
  }, 120_000);

  it("keeps the kit's variable IDs when the design file changes, so areas can follow the new version", async () => {
    const { decodeRevision } = await import("../lib/kit.mjs");
    const ids = async (folder) => {
      const { graph } = decodeRevision(await readFile(join(root, folder, "ui-kit.library.json"), "utf8"));
      return Object.fromEntries([...graph.variables.values()].map((v) => [v.name, v.id]));
    };
    const changed = await convertChanged((d) => {
      d.variables = { added: { type: "number", value: 1 }, ...d.variables };
    });
    expect(changed.mapping.library.revisionId).not.toBe(first.mapping.library.revisionId);
    expect(await ids("changed")).toMatchObject(await ids("first"));
  }, 120_000);

  it("leaves the design file unchanged", async () => {
    const { createHash } = await import("node:crypto");
    const sha256 = createHash("sha256").update(await readFile(pen)).digest("hex");
    expect(first.mapping.source.sha256).toBe(sha256);
  });

  const convertChanged = async (change) => {
    const doc = await json(pen);
    const frames = await json(map);
    change(doc, frames);
    const at = (name) => join(root, name);
    await writeFile(at("changed.pen"), JSON.stringify(doc));
    await writeFile(at("changed.json"), JSON.stringify(frames));
    return convertDesign({ pen: at("changed.pen"), map: at("changed.json"), out: at("changed") });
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
  }, 120_000);
});
