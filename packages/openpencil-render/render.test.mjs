import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cloudChecksum, splitCloudDocument } from "@open-pencil/cloud/client";
import { createCanvasKitRasterCodec, oversizedRaster, withHeadlessExport } from "@open-pencil/core/io/formats/raster";
import { BUILTIN_IO_FORMATS, IORegistry } from "@open-pencil/core/io";
import { parseFigFile } from "@open-pencil/core/io/formats/fig";
import { codeWithinLimit, failureOf, pngWithinLimit, render, savedTime } from "./render.mjs";

const MiB = 1024 * 1024;
const token = "test-token";
const documentId = "2167d4a9-8093-4aab-b696-826615b11432";
const revisionId = "90b4cc19-099b-4cc9-881f-ff277f953426";
const workspaceId = "8460f899-6a34-4319-b2ce-21fd38dbfe4b";
const updatedAt = "2025-01-01T00:00:00Z";

const twoFrames = [
  { type: "frame", id: "first", name: "First frame", width: 40, height: 30, fill: "#2255CC" },
  { type: "frame", id: "second", name: "Second frame", x: 50, width: 30, height: 25, fill: "#CC5522" },
];
// A 2 by 2 opaque green PNG.
const greenImage = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNkOMHwn4GBgYGJAQoAGqgByyNdKTYAAAAASUVORK5CYII=";

async function fixture(t, {
  saved = true, storedBytes, storageUrl, hidden = false, failRevision = false, children = twoFrames, prepare, lastModified, apiStatus, corrupt = false,
  answeredId = documentId, apiBody,
} = {}) {
  const io = new IORegistry(BUILTIN_IO_FORMATS);
  const { graph } = await io.readDocument({
    name: "fixture.pen",
    data: Buffer.from(JSON.stringify({ version: "2.8", children })),
  });
  if (hidden) {
    for (const id of graph.getPages()[0].childIds) graph.updateNode(id, { visible: false });
  }
  prepare?.(graph);
  const written = await io.writeDocument("fig", graph, { renderThumbnail: false });
  // Cloud stores a revision's images apart from the file and the renderer puts them back.
  const { lean, images: stored } = await splitCloudDocument(written.data);
  const data = corrupt ? Buffer.from("not an OpenPencil file") : lean;
  const checksum = await cloudChecksum(data);
  const storedImages = await Promise.all(stored.map(async image => ({ ...image, checksum: await cloudChecksum(image.bytes) })));
  // The layer IDs of the saved file, by layer name.
  const saved_ = await parseFigFile(written.data.slice().buffer);
  const ids = Object.fromEntries([...saved_.getAllNodes()].map(node => [node.name, node.id]));
  const requests = [];
  let markImageStarted;
  let markImageClosed;
  const imageStarted = new Promise(resolve => { markImageStarted = resolve; });
  const imageClosed = new Promise(resolve => { markImageClosed = resolve; });
  const server = createServer((req, res) => {
    requests.push([req.url, req.headers.authorization]);
    const document = { id: answeredId, name: "fixture", workspaceId, currentRevisionId: saved ? revisionId : null, version: 1, createdAt: updatedAt, updatedAt };
    if (req.url === "/image") {
      res.on("close", markImageClosed);
      res.writeHead(200);
      res.flushHeaders();
      markImageStarted();
      return;
    }
    if (req.url === "/revision") {
      if (lastModified) res.setHeader("last-modified", lastModified);
      if (!failRevision) return res.end(data);
      void imageStarted.then(() => { res.statusCode = 502; res.end(); });
      return;
    }
    const storedImage = storedImages.find(image => req.url === `/images/${image.name}`);
    if (storedImage) return res.end(storedImage.bytes);
    res.setHeader("content-type", "application/json");
    if (apiStatus) {
      res.statusCode = apiStatus;
      return res.end(JSON.stringify({ error: { code: "internal", message: `refused ${req.headers.authorization}` } }));
    }
    if (apiBody !== undefined) return res.end(apiBody);
    if (req.url === `/api/documents/${documentId}/summary`) return res.end(JSON.stringify({ document }));
    if (!saved) {
      res.statusCode = 404;
      return res.end(JSON.stringify({ error: { code: "not_found", message: "Document not found" } }));
    }
    const images = failRevision ? [{
      name: "image.png", checksum, byteSize: 100,
      download: { url: baseUrl + "/image", method: "GET", headers: {}, expiresAt: updatedAt },
    }] : storedImages.map(image => ({
      name: image.name, checksum: image.checksum, byteSize: image.bytes.byteLength,
      download: { url: `${baseUrl}/images/${image.name}`, method: "GET", headers: {}, expiresAt: updatedAt },
    }));
    return res.end(JSON.stringify({ document: {
      document, revisionId, checksum, byteSize: storedBytes ?? data.byteLength, contentType: "application/octet-stream", images,
      download: { url: storageUrl ?? baseUrl + "/revision", method: "GET", headers: {}, expiresAt: updatedAt },
    } }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const outDir = await mkdtemp(join(tmpdir(), "openpencil-render-test-"));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(outDir, { force: true, recursive: true });
  });
  return { input: { baseUrl, token, documentId, outDir }, requests, imageClosed, ids, sceneGraph: Object.getPrototypeOf(saved_) };
}

const stepFailed = code => ({ ok: false, code, message: "OpenPencil could not render the saved document" });

// A stored PNG, decoded once: its size, and any pixel as [red, green, blue, alpha].
async function readImage(input, reply) {
  const png = await readFile(join(input.outDir, reply.files.image));
  const { width, height, data } = await withHeadlessExport(async (_, canvasKit) => createCanvasKitRasterCodec(canvasKit).decode(png));
  return { size: [width, height], at: (x, y) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)] };
}

const box = (width, height) => ({ minX: 0, minY: 0, maxX: width, maxY: height });

test("batches a saved frame and a deleted frame and leaves a missing Last-Modified unknown", async t => {
  const { input, requests } = await fixture(t);
  const assets = await render({ ...input, want: "assets" });
  assert.equal(assets.ok, true);
  assert.deepEqual(assets.assets.map(frame => frame.title), ["First frame", "Second frame"]);
  assert.equal(assets.revisionId, revisionId);
  requests.length = 0;
  const targets = [
    { nodeId: assets.assets[0].nodeId, want: ["image", "tokens", "code"] },
    { nodeId: "99:99", want: ["image"] },
  ];
  const reply = await render({ ...input, want: ["image", "tokens", "code"], targets });
  assert.equal(reply.ok, true);
  assert.equal(reply.revisionId, revisionId);
  assert.equal(reply.savedAt, null);
  assert.deepEqual(reply.results.map(item => item.ok), [true, false]);
  assert.equal(reply.results[1].code, "frame_not_found");
  const [first] = reply.results;
  assert.equal(first.title, "First frame");
  const png = await readFile(join(input.outDir, first.files.image));
  assert.equal(png.readUInt32BE(16), 80);
  assert.equal(png.readUInt32BE(20), 60);
  assert.match(await readFile(join(input.outDir, first.files.code), "utf8"), /className=/);
  assert.deepEqual(requests, [[`/api/documents/${documentId}`, `Bearer ${token}`], ["/revision", undefined]]);
});

test("reports a never-saved summary after the download returns 404", async t => {
  const { input } = await fixture(t, { saved: false });
  assert.deepEqual(await render({ ...input, want: ["image"] }), {
    ok: false, code: "never_saved", message: "This document has no saved version yet",
  });
});


test("exports a blank first page when its layers are hidden", async t => {
  const { input } = await fixture(t, { hidden: true });
  const reply = await render({ ...input, want: ["image", "tokens"] });
  assert.equal(reply.ok, true);
  const png = await readFile(join(input.outDir, reply.files.image));
  assert.equal(png.readUInt32BE(16), 1);
  assert.equal(png.readUInt32BE(20), 1);
  assert.ok(reply.files.tokens);
});

test("exports a blank first page when its only layer is text with no ink", async t => {
  // The library sizes this page by the text's ink, which is nothing, and not by the text's box.
  const { input } = await fixture(t, { children: [
    { type: "text", id: "blank", name: "Blank", content: " ", fill: "#000000", fontFamily: "Inter", fontSize: 16 },
  ] });
  const reply = await render({ ...input, want: ["image", "tokens"] });
  assert.equal(reply.ok, true);
  assert.deepEqual((await readImage(input, reply)).size, [1, 1]);
  assert.ok(reply.files.tokens);
});

test("uses the stored file's HTTP date only when valid", () => {
  assert.equal(savedTime("Wed, 23 Dec 2026 00:11:56 GMT"), "2026-12-23T00:11:56.000Z");
  assert.equal(savedTime("42"), null);
  assert.equal(savedTime(null), null);
});

test("retries an oversized PNG at 1x", async () => {
  const scales = [];
  const image = await pngWithinLimit(async scale => {
    scales.push(scale);
    return Buffer.alloc(scale === 2 ? 5 * MiB + 1 : 32);
  });
  assert.deepEqual(scales, [2, 1]);
  assert.equal(image.png.byteLength, 32);
  assert.equal(image.reduced, undefined);
});

test("retries at 1x if Core refuses 2x raster dimensions", async () => {
  const smallerPng = Buffer.alloc(32);
  assert.deepEqual(await pngWithinLimit(async scale => {
    const dimensions = oversizedRaster(4100 * scale, 4100 * scale);
    if (dimensions) throw new RangeError(dimensions);
    return smallerPng;
  }), { png: smallerPng });
  await assert.rejects(pngWithinLimit(async () => { throw new RangeError("unexpected"); }), /unexpected/);
});

test("draws a design over a 1x limit at the largest reduced size that fits, and says which limit", async () => {
  // The first page of docs/design.pen. Its 2x and 1x sizes are over the pixel limit, so neither is tried.
  const [width, height] = [14_428, 77_600];
  const scales = [];
  const overPixels = await pngWithinLimit(async scale => {
    scales.push(scale);
    return Buffer.alloc(32);
  }, box(width, height));
  assert.equal(scales.length, 1);
  // One pixel over the size the library would draw twice as large and shrink.
  assert.ok(Math.abs(width * scales[0] * height * scales[0] - (4096 * 4096 + 1)) < 0.001);
  assert.ok(Math.ceil(width * scales[0]) * Math.ceil(height * scales[0]) > 4096 * 4096);
  // The scale comes from the exact bounds. From the rounded 1x size, this page would land on 4096 by 4096.
  const fractional = [];
  await pngWithinLimit(async scale => { fractional.push(Math.ceil(9000.5 * scale)); return Buffer.alloc(32); }, box(9000.5, 9000.5));
  assert.deepEqual(fractional, [4097]);
  assert.equal(overPixels.reduced, "image_reduced_pixel_limit");

  // Over the pixel limit at 2x only: 1x is the first size tried, and nothing is reduced.
  const tried = [];
  assert.deepEqual(await pngWithinLimit(async scale => {
    tried.push(scale);
    return Buffer.alloc(32);
  }, box(5000, 5000)), { png: Buffer.alloc(32) });
  assert.deepEqual(tried, [1]);

  // A PNG over 5 MiB at 1x and at the first reduced size.
  const sizes = [];
  const overBytes = await pngWithinLimit(async scale => {
    sizes.push(Math.round(4000 * scale));
    return Buffer.alloc(scale < 0.6 ? 32 : 5 * MiB + 1);
  }, box(4000, 6000));
  assert.deepEqual(sizes, [4000, 3344, 1672]);
  assert.equal(overBytes.reduced, "image_reduced_byte_limit");

  assert.equal(await pngWithinLimit(async () => Buffer.alloc(5 * MiB + 1), box(4000, 6000)), null);
});

test("stores a whole-file snapshot of a page over the pixel limit with its tokens and a reduced image", async t => {
  // 9000 by 9000 pixels at 1x, over the library's 8192 by 8192.
  const { input } = await fixture(t, { children: [
    twoFrames[0], { type: "frame", id: "far", name: "Far frame", x: 8970, y: 8970, width: 30, height: 30, fill: "#CC5522" },
  ] });
  const reply = await render({ ...input, want: ["image", "tokens"] });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.warnings, ["image_reduced_pixel_limit"]);
  assert.equal(reply.files.tokens, "tokens.json");
  assert.ok(JSON.parse(await readFile(join(input.outDir, reply.files.tokens), "utf8")));
  const image = await readImage(input, reply);
  // A square page is the one that would otherwise land exactly on the size the library draws twice as large.
  assert.deepEqual(image.size, [4097, 4097]);
  // The first frame is still in the top left corner, and the far one in the bottom right.
  assert.deepEqual(image.at(4, 4), [0x22, 0x55, 0xCC, 255]);
  assert.deepEqual(image.at(4090, 4090), [0xCC, 0x55, 0x22, 255]);
  assert.equal(image.at(2048, 2048)[3], 0);
});

test("lists only frames placed on a page or in a section", async t => {
  const { input, ids } = await fixture(t, {
    children: [
      { type: "frame", id: "screen", name: "Screen", width: 40, height: 30, children: [
        { type: "frame", id: "row", name: "Nested row", width: 20, height: 10, children: [
          { type: "frame", id: "cell", name: "Nested cell", width: 5, height: 5 },
        ] },
      ] },
      { type: "frame", id: "button", name: "Button component", reusable: true, x: 50, width: 30, height: 25 },
      { type: "frame", id: "grouped", name: "Screen in a section", x: 100, width: 30, height: 25, children: [
        { type: "frame", id: "inner", name: "Nested in a sectioned frame", width: 5, height: 5 },
      ] },
      { type: "rectangle", id: "shape", name: "Shape", x: 150, width: 10, height: 10 },
    ],
    prepare(graph) {
      const page = graph.getPages()[0];
      const byName = name => [...graph.getAllNodes()].find(node => node.name === name).id;
      const outer = graph.createNode("SECTION", page.id, { name: "Outer section", x: 90, width: 200, height: 100 });
      const section = graph.createNode("SECTION", outer.id, { name: "Section", width: 100, height: 100 });
      graph.reparentNode(byName("Screen in a section"), section.id);
    },
  });
  const assets = await render({ ...input, want: "assets" });
  assert.equal(assets.ok, true);
  assert.deepEqual(assets.assets.map(frame => frame.title), ["Screen", "Screen in a section"]);
  // A layer asked for by ID is added when it can be linked, and never twice.
  const namesWith = async nodeId => (await render({ ...input, want: "assets", nodeId })).assets.map(frame => frame.title);
  assert.deepEqual(await namesWith(ids["Nested cell"]), ["Screen", "Screen in a section", "Nested cell"]);
  assert.deepEqual(await namesWith(ids["Button component"]), ["Screen", "Screen in a section", "Button component"]);
  for (const other of [ids.Screen, ids.Shape, "99:99"]) assert.deepEqual(await namesWith(other), ["Screen", "Screen in a section"]);
});

test("adds the layer ID to frames that share a name", async t => {
  const { input, ids } = await fixture(t, {
    children: [
      { type: "frame", id: "light", name: "Checkout", width: 40, height: 30 },
      { type: "frame", id: "dark", name: " Checkout ", x: 50, width: 40, height: 30 },
      { type: "frame", id: "other", name: "Confirmation", x: 100, width: 40, height: 30 },
      { type: "frame", id: "screen", name: "Card", x: 200, width: 40, height: 30, children: [
        { type: "frame", id: "row", name: "Row", width: 30, height: 20, children: [{ type: "frame", id: "nested", name: " Card", width: 5, height: 5 }] },
      ] },
      { type: "rectangle", id: "shape", name: "Confirmation", x: 150, width: 10, height: 10 },
    ],
  });
  const nested = ids[" Card"];
  const { assets } = await render({ ...input, want: "assets", nodeId: nested });
  const [light, dark, other, card] = assets;
  assert.deepEqual(assets.map(frame => frame.title), [
    `Checkout · ${light.nodeId}`, `Checkout · ${dark.nodeId}`, "Confirmation", `Card · ${card.nodeId}`, `Card · ${nested}`,
  ]);
  const targets = [dark, other].map(({ nodeId }) => ({ nodeId, want: ["code"] }));
  const reply = await render({ ...input, want: ["code"], targets });
  assert.deepEqual(reply.results.map(item => item.title), [dark.title, "Confirmation"]);
});

test("snapshots a component the way it snapshots a frame", async t => {
  const { input, ids } = await fixture(t, { children: [
    twoFrames[0],
    { type: "frame", id: "button", name: "Button component", reusable: true, x: 50, width: 30, height: 25, fill: "#CC5522" },
    { type: "rectangle", id: "shape", name: "Shape", x: 100, width: 10, height: 10, fill: "#000000" },
  ], prepare: graph => {
    const set = graph.createNode("COMPONENT_SET", graph.getPages()[0].id, { name: "Button set", x: 200, width: 50, height: 40 });
    graph.createNode("COMPONENT", set.id, {
      name: "Variant", x: 10, y: 10, width: 30, height: 20,
      fills: [{ type: "SOLID", color: { r: 0, g: 1, b: 0, a: 1 }, opacity: 1, visible: true }],
    });
  } });
  const component = await render({ ...input, nodeId: ids["Button component"], want: ["image", "tokens", "code"] });
  assert.equal(component.ok, true);
  const image = await readImage(input, component);
  assert.deepEqual(image.size, [60, 50]);
  assert.deepEqual(image.at(30, 25), [0xCC, 0x55, 0x22, 255]);
  assert.match(await readFile(join(input.outDir, component.files.code), "utf8"), /data-name="Button component"/);
  // A set of variants is drawn whole, and so is one variant inside it.
  const set = await render({ ...input, nodeId: ids["Button set"], want: ["image", "code"] });
  assert.equal(set.ok, true);
  const setImage = await readImage(input, set);
  assert.deepEqual(setImage.size, [100, 80]);
  assert.deepEqual(setImage.at(50, 40), [0, 255, 0, 255]);
  const variant = await render({ ...input, nodeId: ids.Variant, want: ["image"] });
  assert.deepEqual((await readImage(input, variant)).size, [60, 40]);
  // A layer that is neither a frame nor a component still has no snapshot.
  assert.equal((await render({ ...input, nodeId: ids.Shape, want: ["image"] })).code, "frame_not_found");
});

test("returns the stored file's Last-Modified time as the save time", async t => {
  const { input } = await fixture(t, { lastModified: "Wed, 23 Dec 2026 00:11:56 GMT" });
  const reply = await render({ ...input, want: ["tokens"] });
  assert.equal(reply.ok, true);
  assert.equal(reply.savedAt, "2026-12-23T00:11:56.000Z");
  const batch = await render({ ...input, want: ["tokens"], targets: [{ want: ["tokens"] }] });
  assert.equal(batch.savedAt, "2026-12-23T00:11:56.000Z");
});

test("puts a separately stored image back before drawing", async t => {
  const { input, ids, requests } = await fixture(t, { children: [
    { type: "frame", id: "photo", name: "Photo", width: 40, height: 30, fill: { type: "image", url: greenImage, mode: "stretch" } },
  ] });
  const reply = await render({ ...input, nodeId: ids.Photo, want: ["image"] });
  assert.equal(reply.ok, true);
  const stored = requests.filter(([url]) => url.startsWith("/images/"));
  assert.equal(stored.length, 1);
  // Storage addresses are signed. The token goes only to the API.
  assert.deepEqual(requests.filter(([, authorization]) => authorization).map(([url]) => url), [`/api/documents/${documentId}`]);
  const image = await readImage(input, reply);
  assert.deepEqual(image.size, [80, 60]);
  assert.deepEqual(image.at(40, 30), [0, 200, 0, 255]);
});

test("draws two frames of one page from one download, each with its own image and code", async t => {
  const { input, ids, requests } = await fixture(t);
  const want = ["image", "tokens", "code"];
  const reply = await render({ ...input, want, targets: [
    { nodeId: ids["First frame"], want }, { nodeId: ids["Second frame"], want },
  ] });
  assert.deepEqual(reply.results.map(item => item.ok), [true, true]);
  assert.deepEqual(requests.map(([url]) => url), [`/api/documents/${documentId}`, "/revision"]);
  const [first, second] = await Promise.all(reply.results.map(item => readImage(input, item)));
  assert.deepEqual(first.size, [80, 60]);
  assert.deepEqual(second.size, [60, 50]);
  assert.deepEqual(first.at(40, 30), [0x22, 0x55, 0xCC, 255]);
  assert.deepEqual(second.at(30, 25), [0xCC, 0x55, 0x22, 255]);
  const [firstCode, secondCode] = await Promise.all(reply.results.map(item => readFile(join(input.outDir, item.files.code), "utf8")));
  assert.match(firstCode, /data-name="First frame"/);
  assert.match(secondCode, /data-name="Second frame"/);
  assert.deepEqual(reply.results.map(item => item.files.tokens), ["tokens.json", "tokens.json"]);
});

test("names why the OpenPencil server could not be read, without the token", async t => {
  const { input } = await fixture(t, { apiStatus: 500 });
  const refused = failureOf(await render({ ...input, want: "assets" }).catch(error => error));
  assert.deepEqual(refused, { ok: false, code: "api_status", message: "OpenPencil could not render the saved document", status: 500 });

  const closed = createServer();
  await new Promise(resolve => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address();
  await new Promise(resolve => closed.close(resolve));
  const unreachable = failureOf(await render({ ...input, baseUrl: `http://127.0.0.1:${port}`, want: "assets" }).catch(error => error));
  assert.equal(unreachable.code, "network");

  const unreadable = await fixture(t, { corrupt: true });
  const corrupt = failureOf(await render({ ...unreadable.input, want: "assets" }).catch(error => error));
  assert.equal(corrupt.code, "unreadable_document");

  // An error code that looks like a network one counts only when a request raised it.
  const elsewhere = failureOf(Object.assign(new Error(token), { code: "ENOSPC" }));
  assert.equal(elsewhere.code, "unknown");
  assert.doesNotMatch(JSON.stringify([refused, unreachable, corrupt, elsewhere]), new RegExp(token));
});

test("names a reply about another document, and a reply it cannot read, without the token", async t => {
  // The server answers with a document other than the one asked for, as a misrouted request would.
  const other = await fixture(t, { answeredId: "5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a" });
  const wrongDocument = await render({ ...other.input, want: ["image", "tokens"] });
  assert.deepEqual(wrongDocument, stepFailed("wrong_document"));
  // Nothing is downloaded from storage for a document that was not asked for.
  assert.deepEqual(other.requests.map(([url]) => url), [`/api/documents/${documentId}`]);

  // A 200 reply that is not JSON, as a proxy's own page is. The error quotes the start of the body.
  const page = await fixture(t, { apiBody: `${token} is not a document` });
  const pageError = await render({ ...page.input, want: "assets" }).catch(error => error);
  assert.match(pageError.message, new RegExp(token));
  // JSON of another shape. The library's error for it does not quote the body, so this one checks the code only.
  const shape = await fixture(t, { apiBody: JSON.stringify({ document: { secret: token } }) });
  const shapeError = await render({ ...shape.input, want: "assets" }).catch(error => error);
  assert.ok(shapeError instanceof Error);
  const replies = [failureOf(pageError), failureOf(shapeError)];
  assert.deepEqual(replies, [stepFailed("download"), stepFailed("download")]);
  assert.doesNotMatch(JSON.stringify([wrongDocument, ...replies]), new RegExp(token));
});

test("names a failed token export without its error text", async t => {
  const { input, sceneGraph } = await fixture(t);
  // No saved document was found that makes the pinned library's export throw, so the library's read of the
  // variable collections is made to fail here, with the token in the error.
  const collections = t.mock.method(sceneGraph, "getLiveCollections", () => { throw new Error(`cannot read ${token}`); });
  const error = await render({ ...input, want: ["image", "tokens"] }).catch(value => value);
  assert.equal(collections.mock.callCount(), 1);
  assert.match(error.message, new RegExp(token));
  const reply = failureOf(error);
  assert.deepEqual(reply, stepFailed("tokens_failed"));
  assert.doesNotMatch(JSON.stringify(reply), new RegExp(token));
  // A snapshot that asks for no tokens never runs the export.
  assert.equal((await render({ ...input, want: ["image"] })).ok, true);
  assert.equal(collections.mock.callCount(), 1);
});

test("names a frame that could not be stored, and still stores the others", async t => {
  const { input, ids } = await fixture(t);
  // The first frame's image cannot be written, because a folder already has its name. The folder's path holds the
  // token, so the write error names it; the renderer drops that error, and the reply must not carry the path.
  const outDir = join(input.outDir, token);
  await mkdir(join(outDir, "0.png"), { recursive: true });
  const reply = await render({ ...input, outDir, want: ["image"], targets: [
    { nodeId: ids["First frame"], want: ["image"] }, { nodeId: ids["Second frame"], want: ["image"] },
  ] });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.results[0], stepFailed("render_failed"));
  assert.deepEqual(reply.results[1], { ok: true, files: { image: "1.png" }, warnings: [], title: "Second frame" });
  assert.deepEqual((await readImage({ outDir }, reply.results[1])).size, [60, 50]);
  // A snapshot of one design returns the failure itself.
  const single = await render({ ...input, outDir, nodeId: ids["First frame"], want: ["image"] });
  assert.deepEqual(single, stepFailed("render_failed"));
  assert.doesNotMatch(JSON.stringify([reply, single]), new RegExp(token));
});

test("reports a redirect as its own failure and does not follow it", async t => {
  const followed = [];
  const elsewhere = createServer((req, res) => { followed.push(req.url); res.end("{}"); });
  await new Promise(resolve => elsewhere.listen(0, "127.0.0.1", resolve));
  const redirecting = createServer((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${elsewhere.address().port}/login` });
    res.end(`sign in ${req.headers.authorization}`);
  });
  await new Promise(resolve => redirecting.listen(0, "127.0.0.1", resolve));
  t.after(() => Promise.all([elsewhere, redirecting].map(server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }))));
  const address = `http://127.0.0.1:${redirecting.address().port}`;
  const redirect = { ok: false, code: "redirect", message: "OpenPencil could not render the saved document" };

  // The OpenPencil server answers the API request with a redirect, as a sign-in proxy does.
  const api = failureOf(await render({ baseUrl: address, token, documentId, want: "assets" }).catch(error => error));
  assert.deepEqual(api, redirect);
  // The storage host answers the download with one.
  const { input } = await fixture(t, { storageUrl: `${address}/revision` });
  assert.deepEqual(failureOf(await render({ ...input, want: "assets" }).catch(error => error)), redirect);
  assert.deepEqual(followed, []);
});

test("reports an untrusted certificate as its own failure", async t => {
  const certificate = { ok: false, code: "certificate", message: "Chorus does not trust the OpenPencil server's certificate" };
  const request = { baseUrl: "https://127.0.0.1:1", token, documentId, want: "assets" };
  const reach = fetch;
  const untrusted = () => new TypeError("fetch failed", { cause: Object.assign(new Error(token), { code: "SELF_SIGNED_CERT_IN_CHAIN" }) });
  const refuse = t.mock.method(globalThis, "fetch", async () => { throw untrusted(); });
  assert.deepEqual(failureOf(await render(request).catch(error => error)), certificate);
  refuse.mock.mockImplementation(async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(token), { code: "ECONNRESET" }) }); });
  assert.equal(failureOf(await render(request).catch(error => error)).code, "network");

  // OpenPencil chooses the storage address, so a storage host's certificate gets the general message.
  const { input } = await fixture(t, { storageUrl: "https://127.0.0.1:1/revision" });
  refuse.mock.mockImplementation(async (address, init) => {
    if (String(address).startsWith("https:")) throw untrusted();
    return reach(address, init);
  });
  assert.deepEqual(
    failureOf(await render({ ...input, want: "assets" }).catch(error => error)),
    { ok: false, code: "storage_certificate", message: "OpenPencil could not render the saved document" },
  );
  refuse.mock.restore();

  // A real handshake, when this machine can make a throwaway certificate.
  const dir = await mkdtemp(join(tmpdir(), "openpencil-render-tls-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  try {
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
      "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"),
    ], { stdio: "ignore" });
  } catch {
    t.diagnostic("openssl is not available, so the handshake was not exercised");
    return;
  }
  const server = createTlsServer({ key: await readFile(join(dir, "key.pem")), cert: await readFile(join(dir, "cert.pem")) }, (_, res) => res.end("{}"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const error = await render({ baseUrl: `https://127.0.0.1:${server.address().port}`, token, documentId, want: "assets" }).catch(value => value);
  assert.deepEqual(failureOf(error), certificate);
  const stored = await fixture(t, { storageUrl: `https://127.0.0.1:${server.address().port}/revision` });
  assert.equal(failureOf(await render({ ...stored.input, want: "assets" }).catch(value => value)).code, "storage_certificate");
});

test("omits Tailwind JSX larger than the cap in UTF-8", () => {
  assert.equal(codeWithinLimit("é".repeat(MiB / 2 + 1)), null);
  assert.equal(codeWithinLimit("x".repeat(MiB)).length, MiB);
});

test("requires HTTPS for OpenPencil rendering outside literal loopback", async () => {
  assert.equal((await render({ baseUrl: "http://pencil.invalid", token, documentId, want: "assets" })).code, "insecure_endpoint");
});

test("rejects an oversized saved revision before downloading objects", async t => {
  const { input, requests } = await fixture(t, { storedBytes: 385 * MiB });
  assert.equal((await render({ ...input, want: "assets" })).code, "document_too_large");
  assert.equal(requests.length, 1);
});

test("checks the operator's storage origin restriction before downloading objects", async t => {
  const { input, requests } = await fixture(t, { storageUrl: "https://storage.invalid/revision" });
  const old = process.env.OPENPENCIL_RENDER_STORAGE_ORIGINS;
  t.after(() => {
    if (old === undefined) delete process.env.OPENPENCIL_RENDER_STORAGE_ORIGINS;
    else process.env.OPENPENCIL_RENDER_STORAGE_ORIGINS = old;
  });
  process.env.OPENPENCIL_RENDER_STORAGE_ORIGINS = "https://trusted-storage.invalid";
  assert.equal((await render({ ...input, want: "assets" })).code, "untrusted_storage");
  assert.equal(requests.length, 1);
});

test("aborts a sibling image download when the revision object fails", { timeout: 5_000 }, async t => {
  const { input, imageClosed } = await fixture(t, { failRevision: true });
  const error = await render({ ...input, want: "assets" }).catch(value => value);
  assert.match(error.message, /HTTP 502/);
  assert.equal(failureOf(error).code, "storage");
  await imageClosed;
});
