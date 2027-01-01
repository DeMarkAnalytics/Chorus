import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readList, writeList } from "../lib/export.mjs";
import { reasons, repo } from "../lib/report.mjs";
import { discovery, skipWithoutOpenPencil } from "./helpers.mjs";

const SERVER = "https://design.example:8443";
const location = { kind: "cloud", origin: SERVER, workspaceId: "workspace-1" };
const libraries = [
  { libraryId: "kit", revisionId: "r1", enabled: true, name: "UI Kit", location, assets: [{ key: "a", type: "COMPONENT", name: "Ä", contentHash: "1" }] },
  { libraryId: "icons", revisionId: "r2", enabled: false },
];
const clean = JSON.parse(JSON.stringify(libraries.map((library) => ({ ...library, location: undefined }))));
const picture = new Uint8Array([1, 2, 3, 250]);
const pictureName = createHash("sha1").update(picture).digest("hex");

describe.skipIf(skipWithoutOpenPencil)("the server's address in a copy", { timeout: 60_000 }, () => {
  let withoutLibraryLocations;
  let refuseServer;
  let io;
  let SceneGraph;
  let fig;
  let zip;
  let saved;
  beforeAll(async () => {
    ({ refuseServer, withoutLibraryLocations } = await import("../lib/clean.mjs"));
    const { BUILTIN_IO_FORMATS, IORegistry } = await import("@open-pencil/core/io");
    ({ SceneGraph } = await import("@open-pencil/scene-graph"));
    fig = await import("@open-pencil/fig");
    zip = await import("fflate");
    io = new IORegistry(BUILTIN_IO_FORMATS);
    saved = await document();
  }, 60_000);

  /** A saved document with two pages. `libraries` is its library record, and `edit` can change it before the save. */
  const document = async ({ record = libraries, edit = () => {} } = {}) => {
    // The same layer IDs each time, as in two versions of one document.
    let last = 0;
    const graph = new SceneGraph(() => `1:${++last}`);
    graph.updateNode(graph.rootId, {
      pluginData: [
        { pluginId: "test", key: "before", value: "1" },
        { pluginId: "open-pencil", key: "enabledLibraries", value: typeof record === "string" ? record : JSON.stringify(record) },
      ],
    });
    const { id: modes } = graph.createCollection("Mode");
    graph.createVariable("accent", "COLOR", modes, { r: 1, g: 0.1, b: 0, a: 1 });
    const [page] = graph.getPages();
    const card = graph.createNode("FRAME", page.id, { name: "Card", x: 10.3, y: 20, width: 200, height: 100 });
    graph.createNode("TEXT", card.id, { name: "Label", text: "Save ✓", width: 80, height: 20 });
    graph.images.set(pictureName, picture);
    const fills = [{ type: "IMAGE", imageHash: pictureName, imageScaleMode: "FILL", opacity: 1, visible: true, color: { r: 0, g: 0, b: 0, a: 1 } }];
    graph.createNode("RECTANGLE", card.id, { name: "Photo", width: 50, height: 50, fills });
    graph.createNode("ELLIPSE", graph.addPage("Archive").id, { name: "Dot", width: 5, height: 5 });
    edit(graph, (name) => [...graph.getAllNodes()].find((node) => node.name === name).id);
    return (await io.writeDocument("fig", graph, { renderThumbnail: false })).data;
  };
  /** `bytes` with its records changed by `change`, written again with the packages. `container` replaces what else the file says. */
  const rewritten = async (bytes, change, { container = {}, addToSchema = [] } = {}) => {
    const { buildFigKiwi, decompressFigKiwiData } = await import("@open-pencil/kiwi/fig/container");
    const { parseFigKiwiContainer } = await import("@open-pencil/kiwi/fig/parse");
    const { ByteBuffer, compileSchema, decodeBinarySchema, encodeBinarySchema } = await import("@open-pencil/kiwi/schema-runtime");
    const files = zip.unzipSync(bytes);
    const { schemaDeflated, dataRaw, version, kind } = { ...parseFigKiwiContainer(files["canvas.fig"]), ...container };
    const schema = decodeBinarySchema(new ByteBuffer(decompressFigKiwiData(schemaDeflated)));
    const codec = compileSchema(schema);
    const message = codec.decodeMessage(dataRaw);
    change(message);
    const written = addToSchema.length ? zip.deflateSync(encodeBinarySchema({ ...schema, definitions: [...schema.definitions, ...addToSchema] })) : schemaDeflated;
    return zip.zipSync({ ...files, "canvas.fig": buildFigKiwi(written, codec.encodeMessage(message), version, undefined, kind) });
  };
  const parse = (bytes) => fig.parseFigBuffer(new Uint8Array(bytes).buffer);
  const recordOf = ({ nodeChanges }) => nodeChanges[0].pluginData.find(({ key }) => key === "enabledLibraries");
  const layersOf = async (data) => {
    const { graph } = await io.readDocument({ name: "card.fig", data: data.slice() });
    (await import("@open-pencil/core/io/formats/fig")).populateAllFigPages(graph);
    return graph.getPages().map((page) => [page.name, [...graph.getAllNodes()].filter((node) => graph.closest(node.id, (n) => n.id === page.id)).map((n) => [n.id, n.type, n.name])]);
  };
  const refusal = (bytes, server = SERVER) => refuseServer(bytes, server).then(() => null, (error) => reasons(error));

  it("is taken out of the library record, and every other layer, field and file stays the same", async () => {
    const copy = await withoutLibraryLocations(saved);
    const before = parse(saved);
    const after = parse(copy);
    expect(JSON.parse(recordOf(before).value)).toEqual(libraries);
    expect(recordOf(after).value).toBe(JSON.stringify(clean));
    recordOf(before).value = recordOf(after).value;
    expect(after).toEqual(before);
    const files = (bytes) => Object.entries(zip.unzipSync(bytes)).filter(([name]) => name !== "canvas.fig");
    expect(files(copy)).toEqual(files(saved));
    expect(files(copy).map(([name]) => name)).toContain(`images/${pictureName}`);
  });

  it("is taken out on any layer, and only from OpenPencil's own record, in a file of any version and kind", async () => {
    const value = JSON.stringify(libraries);
    const entries = ["open-pencil", "other"].map((pluginID) => ({ pluginID, key: "enabledLibraries", value }));
    const container = { version: 106, kind: "board" };
    const bytes = await rewritten(saved, ({ nodeChanges }) => (nodeChanges.at(-1).pluginData = entries), { container });
    const after = parse(await withoutLibraryLocations(bytes));
    expect(after.nodeChanges.at(-1).pluginData.map((entry) => entry.value)).toEqual([JSON.stringify(clean), value]);
    expect([after.figKiwiVersion, after.kind]).toEqual([106, "board"]);
  });

  it("leaves a copy that opens with the same pages and layers", async () => {
    const layers = await layersOf(saved);
    expect(layers.map(([name, nodes]) => [name, nodes.length > 1])).toEqual([["Page 1", true], ["Archive", true]]);
    expect(await layersOf(await withoutLibraryLocations(saved))).toEqual(layers);
  });

  it("changes no byte of a document without one, and none of the copies in the repo", async () => {
    for (const record of [clean, [null, 5, "text"], {}, "not JSON"]) {
      const bytes = await document({ record });
      expect(await withoutLibraryLocations(bytes)).toBe(bytes);
    }
    const { documents } = await readList(join(repo, "docs/design/documents.json"));
    for (const { file } of documents.filter((d) => d.copiedAt)) {
      const bytes = new Uint8Array(await readFile(join(repo, "docs/design", file)));
      expect(await withoutLibraryLocations(bytes), file).toBe(bytes);
    }
  });

  it("stays, with an error, when the record can't be changed without losing something else", async () => {
    const { buildFigKiwi, decompressFigKiwiData, parseFigKiwiChunks } = await import("@open-pencil/kiwi/fig/container");
    const files = zip.unzipSync(saved);
    const [schema, records] = parseFigKiwiChunks(files["canvas.fig"]);
    // A byte after the last record: the packages read past it and would not write it.
    const more = new Uint8Array([...decompressFigKiwiData(records), 7]);
    const bytes = zip.zipSync({ ...files, "canvas.fig": buildFigKiwi(schema, more) });
    await expect(withoutLibraryLocations(bytes)).rejects.toThrow("can't be taken out without changing something else");
  });

  it("is refused in any other place, and the error says where without the address", async () => {
    expect(await refusal(await withoutLibraryLocations(saved))).toBeNull();
    const text = (graph, id) => graph.updateNode(id("Label"), { text: "Open https://DESIGN.example/documents/1" });
    const field = (value) => (graph, id) => graph.updateNode(id("Dot"), { pluginData: [{ pluginId: "test", key: "x", value }] });
    const name = (graph, id) => graph.updateNode(id("Card"), { name: "design.example" });
    const inBase64 = (before) => before + Buffer.from(`\0\x01${SERVER}`).toString("base64");
    const start = "the address of the OpenPencil server is still in it: ";
    for (const [edit, place] of [
      [text, /layer \d+:\d+, textData\.characters$/],
      [field(`see ${SERVER}`), /layer \d+:\d+, pluginData\.value$/],
      ...["", "v", "v1", "v1.", "abc"].map((before) => [field(inBase64(before)), /layer \d+:\d+, pluginData\.value$/]),
      [name, /layer \d+:\d+, name$/],
    ]) {
      const message = await refusal(await withoutLibraryLocations(await document({ edit })));
      expect(message).toMatch(place);
      expect(message.startsWith(start)).toBe(true);
      expect(message).not.toMatch(/design\.example/i);
    }
    // A library record that can't be read keeps its address, so the copy is refused.
    const unreadable = await withoutLibraryLocations(await document({ record: `[{"location":"${SERVER}"` }));
    expect(await refusal(unreadable)).toBe(`${start}layer 0:0, pluginData.value`);
  });

  it("is refused in the other files of a copy, in their names and between them", async () => {
    const files = zip.unzipSync(await withoutLibraryLocations(saved));
    const encode = (text) => new TextEncoder().encode(text);
    const start = "the address of the OpenPencil server is still in it: ";
    expect(await refusal(zip.zipSync({ ...files, "meta.json": encode(`{"file_name":"${SERVER}"}`) }))).toBe(`${start}in the file meta.json`);
    expect(await refusal(zip.zipSync({ ...files, "images/x": encode(SERVER) }))).toBe(`${start}in the file images/x`);
    expect(await refusal(zip.zipSync({ ...files, "images/design.example": encode("x") }))).toBe(`${start}in the archive around its files`);
    expect(await refusal(zip.zipSync({ ...files, "images/design.example": encode(SERVER) }))).toBe(`${start}in the name of a part of it`);
    const animation = zip.zipSync({ "a.json": encode(`{"url":"${SERVER}","again":"${SERVER}"}`) });
    expect(Buffer.from(animation).includes("design.example")).toBe(false);
    expect(await refusal(zip.zipSync({ ...files, "images/x": animation }))).toBe(`${start}in the file images/x`);
    expect(await refusal(zip.zipSync({ ...files, "images/x": zip.zipSync({ "b.zip": animation }) }))).toBe(`${start}in the file images/x`);
    const large = (end) => encode(JSON.stringify(Buffer.concat([Buffer.alloc(6_000_000, "picture"), encode(end)]).toString("base64")));
    expect(await refusal(zip.zipSync({ ...files, "images/x": large("") }))).toBeNull();
    expect(await refusal(zip.zipSync({ ...files, "images/x": large(SERVER) }))).toBe(`${start}in the file images/x`);
    const clean = await withoutLibraryLocations(saved);
    const inBlob = await rewritten(clean, (message) => (message.blobs = [...(message.blobs ?? []), { bytes: encode(SERVER) }]));
    expect(await refusal(inBlob)).toBe(`${start}in its records, outside the layers`);
    const addToSchema = [{ name: "design.example", kind: "ENUM", line: 0, column: 0, fields: [] }];
    expect(await refusal(await rewritten(clean, () => {}, { addToSchema }))).toBe(`${start}in its schema`);
  });

  it("is not in the error for a file that can't be read", async () => {
    const files = zip.unzipSync(saved);
    expect(await refusal(new TextEncoder().encode("no design"))).toBe("not a .fig archive");
    const archive = (name) => zip.zipSync({ ...files, "images/other": new Uint8Array(1), [name]: new Uint8Array(1) });
    const damaged = Buffer.from(archive("images/design.example"));
    damaged[damaged.indexOf("images/design.example") - 30] = 0;
    expect(await refusal(new Uint8Array(damaged))).toBe("a file in it can't be unpacked");
    const twice = Buffer.from(archive("images/othex"));
    for (let at; (at = twice.indexOf("images/othex")) >= 0; ) twice.write("images/other", at);
    expect(await refusal(new Uint8Array(twice))).toBe("two files in it have the same name");
    const canvas = files["canvas.fig"];
    const third = zip.zipSync({ ...files, "canvas.fig": new Uint8Array([...canvas, 1, 0, 0, 0, 9]) });
    expect(await refusal(third)).toBe("its canvas.fig can't be read");
  });

  it("is found as an IP address and as a name with other letters than a to z", async () => {
    const holding = (text) => document({ record: clean, edit: (graph, id) => graph.updateNode(id("Label"), { text }) });
    expect(await refusal(await holding("at [2001:db8::1]:80"), "http://[2001:db8::1]")).toContain("textData.characters");
    expect(await refusal(await holding("at BÜCHER.example"), "https://bücher.example")).toContain("textData.characters");
    expect(await refusal(await holding("at xn--bcher-kva.example"), "https://bücher.example")).toContain("textData.characters");
    expect(await refusal(await holding("at other.example"), "https://bücher.example")).toBeNull();
  });

  describe("the command, against a server", () => {
    const documentId = "00000000-0000-4000-8000-000000000001";
    let folder;
    let listener;
    let server;
    let revision;
    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), "design-clean-"));
      await writeFile(join(folder, "token"), "s3cret", { mode: 0o600 });
      listener = createServer((request, response) => {
        const json = (value) => response.setHeader("content-type", "application/json").end(JSON.stringify(value));
        if (request.url === "/.well-known/openpencil") return json({ ...discovery, apiURL: server, authURL: `${server}/api/auth` });
        if (request.url === "/file") return response.end(revision.bytes);
        const day = "2027-01-01T00:00:00.000Z";
        const saved = {
          document: { id: documentId, workspaceId: documentId, name: "Kit", currentRevisionId: revision.id, version: 1, createdAt: day, updatedAt: day },
          revisionId: revision.id,
          byteSize: revision.bytes.length,
          checksum: createHash("sha256").update(revision.bytes).digest("base64"),
          contentType: "application/octet-stream",
          download: { url: `${server}/file`, method: "GET", headers: {}, expiresAt: day },
          images: [],
        };
        return json({ document: saved });
      }).listen(0, "127.0.0.1");
      await once(listener, "listening");
      server = `http://127.0.0.1:${listener.address().port}`;
    });
    afterAll(async () => {
      listener.close();
      await rm(folder, { recursive: true, force: true });
    });

    it("copies without the address, doesn't copy again for it, and stops when it is somewhere else", async () => {
      const list = join(folder, "documents.json");
      const copy = join(folder, "kit.fig");
      const placed = [{ ...libraries[0], location: { ...location, origin: server } }, libraries[1]];
      const save = async (n, options) => (revision = { id: `00000000-0000-4000-8000-00000000000${n}`, bytes: await document(options) });
      const run = () =>
        promisify(execFile)(process.execPath, [join(repo, "scripts/design/export.mjs"), "--list", list, "--server", server, "--token-file", join(folder, "token")]);
      await writeList(list, { documents: [{ title: "Kit", documentId, file: "kit.fig", revisionId: null, copiedAt: null }] });

      await save(2, { record: placed });
      expect((await run()).stdout).toContain("Kit: wrote kit.fig\n");
      const first = await readFile(copy);
      expect(JSON.parse(recordOf(parse(first)).value)).toEqual(clean);

      // Saved without an address, and then with one again: neither is a change of the design.
      for (const [n, record] of [[3, clean], [4, placed]]) {
        await save(n, { record });
        expect((await run()).stdout).toContain("Kit: saved again with the same design, skipped");
        expect((await readFile(copy)).equals(first)).toBe(true);
      }

      await save(5, { record: placed, edit: (graph, id) => graph.updateNode(id("Label"), { text: `See ${server}` }) });
      const before = await readFile(list, "utf8");
      const { code, stderr } = await run().catch((error) => error);
      expect(code).toBe(1);
      expect(stderr).toMatch(/^Kit was not copied: the address of the OpenPencil server is still in it: layer \d+:\d+, textData\.characters\nNo copy was changed\.\n$/);
      expect((await readFile(copy)).equals(first)).toBe(true);
      expect(await readFile(list, "utf8")).toBe(before);
    });
  });
});
