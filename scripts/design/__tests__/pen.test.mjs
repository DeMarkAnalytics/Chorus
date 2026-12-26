import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  areaDocument,
  assertNotesKept,
  assertOnlyModeThemes,
  convertNotes,
  modeOnlyVariables,
  repairLayout,
  splitByArea,
} from "../lib/pen.mjs";

const doc = {
  children: [
    { id: "chip", name: "Chip", type: "frame", reusable: true },
    { id: "home", name: "Home", type: "frame", children: [{ id: "c1", type: "ref", ref: "chip" }] },
    { id: "old", name: "Old", type: "frame" },
  ],
};
const map = (changes = {}) => ({
  areas: { "ui-kit": "Kit", main: "Main" },
  frames: {
    chip: { area: "ui-kit", action: "move" },
    home: { area: "main", action: "move" },
    old: { area: "main", action: "archive" },
    ...changes,
  },
});

describe("splitByArea", () => {
  it("sorts the frames that move and leaves out the archived ones", () => {
    const { areas, stale } = splitByArea(doc, map({ gone: { area: "main", action: "move" } }));
    expect([...areas].map(([area, nodes]) => [area, nodes.map((n) => n.id)])).toEqual([
      ["ui-kit", ["chip"]],
      ["main", ["home"]],
    ]);
    expect(stale).toEqual(["gone"]);
  });

  it.each([
    ["a frame is missing from the map", { home: undefined }, /home \(Home\) is missing from the frame map/],
    ["an area is unknown", { home: { area: "mian", action: "move" } }, /unknown area "mian"/],
    ["an action is unknown", { home: { area: "main", action: "keep" } }, /has action "keep"/],
    ["a component is outside the kit", { chip: { area: "main", action: "move" } }, /belongs in "ui-kit"/],
    ["a used component is archived", { chip: { area: "ui-kit", action: "archive" } }, /component chip, which is not in the kit/],
  ])("fails when %s", (_, changes, message) => {
    expect(() => splitByArea(doc, map(changes))).toThrow(message);
  });

  it.each(["Chip", "chip!"])("fails when the kit has both Chip and %s, because updates pair components by name", (name) => {
    const twice = { children: [...doc.children, { id: "chip2", name, type: "frame", reusable: true }] };
    expect(() => splitByArea(twice, map({ chip2: { area: "ui-kit", action: "move" } }))).toThrow(/chip2 .* and chip \(Chip\) have the same name/);
  });

  it("treats names without Latin letters as the same, and falls back to the layer type", () => {
    const named = (id, name) => ({ id, type: "frame", reusable: true, ...(name && { name }) });
    const inKit = { area: "ui-kit", action: "move" };
    const split = (...nodes) => () => splitByArea({ children: nodes }, map({ a: inKit, b: inKit }));
    expect(split(named("a", "按钮"), named("b", "Component"))).toThrow(/same name/);
    expect(split(named("a"), named("b", "Frame"))).toThrow(/same name/);
    expect(split(named("a"), named("b", "Chip"))).not.toThrow();
  });

  const card = { id: "card", name: "Card", type: "frame", reusable: true };
  it.each([
    ["a screen", "main", { type: "frame", children: [card] }],
    ["a plain kit frame", "ui-kit", { type: "frame", children: [card] }],
    ["another component", "ui-kit", { type: "frame", reusable: true, children: [card] }],
    ["a variant", "ui-kit", { type: "variants", reusable: true, children: [{ id: "v", type: "frame", reusable: true, children: [card] }] }],
  ])("fails when a component sits inside %s", (_, area, node) => {
    const nested = { id: "home", name: "Home", ...node };
    expect(() => splitByArea({ children: [doc.children[0], nested] }, map({ home: { area, action: "move" } }))).toThrow(/card \(Card\) is a component/);
  });

  it("accepts a use of a variant only while that variant is a component", () => {
    const home = { id: "home", type: "frame", children: [{ id: "i", type: "ref", ref: "v1" }] };
    const split = (children) => () => {
      const set = { id: "set", name: "Set", type: "variants", reusable: true, children };
      return splitByArea({ children: [set, home] }, map({ set: { area: "ui-kit", action: "move" } }));
    };
    expect(split([{ id: "v1", name: "One", type: "frame", reusable: true }])).not.toThrow();
    expect(split([{ id: "v1", name: "One", type: "frame" }])).toThrow(/uses component v1, which is not in the kit/);
    expect(split(undefined)).toThrow(/uses component v1/);
  });

  it("does not take a frame named like an object property as mapped", () => {
    const odd = { children: [...doc.children, { id: "constructor", type: "frame" }] };
    expect(() => splitByArea(odd, map())).toThrow(/constructor/);
  });
});

describe("assertOnlyModeThemes", () => {
  it("accepts Mode", () => {
    expect(() => assertOnlyModeThemes([{ id: "a", type: "frame", theme: { Mode: "Dark" } }])).not.toThrow();
  });

  it("fails on another axis, at any depth and inside an instance override", () => {
    const nested = { id: "a", type: "frame", children: [{ id: "b", type: "frame", theme: { Accent: "Blue" } }] };
    const override = { id: "c", type: "ref", descendants: { x: { id: "d", type: "frame", theme: { Base: "Zinc" } } } };
    expect(() => assertOnlyModeThemes([nested, override])).toThrow(/b .*Accent: Blue[\s\S]*d .*Base: Zinc/);
  });
});

describe("modeOnlyVariables", () => {
  const themes = { Mode: ["Light", "Dark"], Accent: ["Clay", "Blue"] };

  it("keeps each color as the default accent showed it", () => {
    const value = [
      { value: "#111111" },
      { value: "#222222", theme: { Mode: "Dark" } },
      { value: "#0000FF", theme: { Accent: "Blue" } },
      { value: "#333333", theme: { Accent: "Clay", Mode: "Dark" } },
    ];
    expect(modeOnlyVariables({ themes, variables: { c: { type: "color", value } } }).c.value).toEqual([
      { value: "#111111" },
      { value: "#333333", theme: { Mode: "Dark" } },
    ]);
  });

  it("fails when a mode has no value", () => {
    const value = [{ value: "#222222", theme: { Mode: "Dark" } }];
    expect(() => modeOnlyVariables({ themes, variables: { c: { type: "color", value } } })).toThrow(/c has no value/);
  });

  it("drops every axis but Mode from an area", () => {
    expect(areaDocument({ version: "1", themes, variables: {} }, []).themes).toEqual({ Mode: ["Light", "Dark"] });
  });
});

describe("notes", () => {
  const source = [{ id: "f", type: "frame", children: [{ id: "n", type: "note", content: "Say this", enabled: false }] }];

  it("become frames that hold the text and stay hidden if they were", () => {
    const { nodes, notes } = convertNotes(source);
    expect(notes).toEqual([{ id: "n", name: "Note", text: "Say this" }]);
    expect(nodes[0].children[0]).toMatchObject({ type: "frame", enabled: false, children: [{ content: "Say this" }] });
  });

  it.each([
    ["lost", new Map()],
    ["cut short", new Map([["n", "Say"]])],
  ])("fail the conversion when the text is %s", (_, texts) => {
    expect(() => assertNotesKept(convertNotes(source).notes, texts)).toThrow(/Note text was lost or changed[\s\S]*n \(Note\)/);
  });

  it("fail the conversion inside an instance, where they would be dropped", () => {
    const instance = { id: "i", type: "ref", descendants: { slot: { children: [{ id: "n", type: "note", content: "Say this" }] } } };
    expect(() => convertNotes([instance])).toThrow(/n \(note\) is inside an instance/);
  });

  it("fail the conversion when the text can't be read", () => {
    expect(() => convertNotes([{ id: "n", type: "note", content: { spans: [] } }])).toThrow(/no plain text/);
  });
});

// npm takes nightlies for the betas' own ranges, and then parts of OpenPencil load twice and share no state.
it("installs every OpenPencil package once, at the pinned version", () => {
  const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
  const pinned = read("package.json").dependencies["@open-pencil/core"];
  const installed = Object.entries(read("package-lock.json").packages)
    .filter(([path]) => /@open-pencil\/[^/]+$/.test(path))
    .map(([path, { version }]) => [path.split("/").at(-1), version]);
  expect(installed.length).toBeGreaterThan(3);
  expect(installed.filter(([, version]) => version !== pinned)).toEqual([]);
  expect(new Set(installed.map(([name]) => name)).size).toBe(installed.length);
});

describe("repairLayout", () => {
  const column = (changes, ...children) => ({ id: "col", type: "frame", layout: "vertical", width: 200, ...changes, children });
  const body = (changes = {}) => ({ id: "body", type: "frame", height: "fill_container", ...changes });
  const repaired = (node) => repairLayout([node])[0];

  it("sizes a layer by its content when it fills the axis its parent takes from its children", () => {
    expect(repaired(column({}, body())).children[0].height).toBe("fit_content");
    expect(repaired(column({ height: "fit_content(40)" }, body({ height: "fill_container(80)" }))).children[0].height).toBe("fit_content");
    // A row is the default, and its axis is the width.
    const row = { id: "row", type: "frame", children: [{ id: "a", type: "frame", width: "fill_container", height: "fill_container" }] };
    expect(repaired(row).children[0]).toMatchObject({ width: "fit_content", height: "fill_container" });
  });

  it.each([
    ["the parent has a size", column({ height: 300 }, body())],
    ["the parent fills its own parent", column({ height: "fill_container" }, body())],
    ["the parent places its children itself", column({ layout: "none" }, body())],
    ["the layer is out of the flow", column({}, body({ layoutPosition: "absolute" }))],
    ["the layer is text", column({}, body({ type: "text" }))],
  ])("leaves a filling layer alone when %s", (_, node) => {
    expect(repaired(node).children[0].height).toBe("fill_container");
  });

  it("packs a spread row from the start when a child fills it, so the gap is kept", () => {
    const row = (changes, ...children) => ({ id: "row", type: "frame", width: 300, gap: 12, justifyContent: "space_between", ...changes, children });
    const button = { id: "b", type: "frame", width: 34 };
    const hint = { id: "h", type: "text", width: "fill_container" };
    expect(repaired(row({}, button, hint, button)).justifyContent).toBe("start");
    expect(repaired(row({}, button, button)).justifyContent).toBe("space_between");
    expect(repaired(row({ gap: undefined }, button, hint)).justifyContent).toBe("space_between");
    expect(repaired(row({ justifyContent: "center" }, button, hint)).justifyContent).toBe("center");
    expect(repaired(row({ width: undefined }, button, hint)).justifyContent).toBe("space_between");
    expect(repaired(row({}, button, { ...hint, enabled: false }, button)).justifyContent).toBe("space_between");
  });

  it("reaches every depth and leaves what it was given unchanged", () => {
    const given = column({ height: 300 }, column({ id: "inner", height: undefined }, body()));
    const before = JSON.stringify(given);
    expect(repaired(given).children[0].children[0].height).toBe("fit_content");
    expect(JSON.stringify(given)).toBe(before);
  });
});
