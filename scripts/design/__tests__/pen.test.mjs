import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  areaDocument,
  assertNotesKept,
  assertOnlyModeThemes,
  convertNotes,
  modeOnlyVariables,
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

  it.each(["main", "ui-kit"])("fails when a component sits inside a frame in %s", (area) => {
    const nested = { id: "home", name: "Home", type: "frame", children: [{ id: "card", name: "Card", type: "frame", reusable: true }] };
    expect(() => splitByArea({ children: [doc.children[0], nested] }, map({ home: { area, action: "move" } }))).toThrow(/card \(Card\) is a component/);
  });

  it("accepts the variants of a kit component", () => {
    const set = { id: "set", name: "Set", type: "variants", reusable: true, children: [{ id: "v1", name: "One", type: "frame", reusable: true }] };
    const home = { id: "home", type: "frame", children: [{ id: "i", type: "ref", ref: "v1" }] };
    expect(() => splitByArea({ children: [set, home] }, map({ set: { area: "ui-kit", action: "move" } }))).not.toThrow();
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
