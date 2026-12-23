import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cloudChecksum } from "@open-pencil/cloud/client";
import { oversizedRaster } from "@open-pencil/core/io/formats/raster";
import { BUILTIN_IO_FORMATS, IORegistry } from "@open-pencil/core/io";
import { codeWithinLimit, pngWithinLimit, render, savedTime } from "./render.mjs";

const MiB = 1024 * 1024;
const token = "test-token";
const documentId = "2167d4a9-8093-4aab-b696-826615b11432";
const revisionId = "90b4cc19-099b-4cc9-881f-ff277f953426";
const workspaceId = "8460f899-6a34-4319-b2ce-21fd38dbfe4b";
const updatedAt = "2025-01-01T00:00:00Z";

async function fixture(t, { saved = true, storedBytes, storageUrl, hidden = false, failRevision = false } = {}) {
  const io = new IORegistry(BUILTIN_IO_FORMATS);
  const { graph } = await io.readDocument({
    name: "fixture.pen",
    data: Buffer.from(JSON.stringify({ version: "2.8", children: [
      { type: "frame", id: "first", name: "First frame", width: 40, height: 30, fill: "#2255CC" },
      { type: "frame", id: "second", name: "Second frame", x: 50, width: 30, height: 25, fill: "#CC5522" },
    ] })),
  });
  if (hidden) {
    for (const id of graph.getPages()[0].childIds) graph.updateNode(id, { visible: false });
  }
  const { data } = await io.writeDocument("fig", graph, { renderThumbnail: false });
  const checksum = await cloudChecksum(data);
  const requests = [];
  let markImageStarted;
  let markImageClosed;
  const imageStarted = new Promise(resolve => { markImageStarted = resolve; });
  const imageClosed = new Promise(resolve => { markImageClosed = resolve; });
  const server = createServer((req, res) => {
    requests.push([req.url, req.headers.authorization]);
    const document = { id: documentId, name: "fixture", workspaceId, currentRevisionId: saved ? revisionId : null, version: 1, createdAt: updatedAt, updatedAt };
    if (req.url === "/image") {
      res.on("close", markImageClosed);
      res.writeHead(200);
      res.flushHeaders();
      markImageStarted();
      return;
    }
    if (req.url === "/revision") {
      if (!failRevision) return res.end(data);
      void imageStarted.then(() => { res.statusCode = 502; res.end(); });
      return;
    }
    res.setHeader("content-type", "application/json");
    if (req.url === `/api/documents/${documentId}/summary`) return res.end(JSON.stringify({ document }));
    if (!saved) {
      res.statusCode = 404;
      return res.end(JSON.stringify({ error: { code: "not_found", message: "Document not found" } }));
    }
    const images = failRevision ? [{
      name: "image.png", checksum, byteSize: 100,
      download: { url: baseUrl + "/image", method: "GET", headers: {}, expiresAt: updatedAt },
    }] : [];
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
  return { input: { baseUrl, token, documentId, outDir }, requests, imageClosed };
}

test("batches a saved frame and a deleted frame and leaves a missing Last-Modified unknown", async t => {
  const { input, requests } = await fixture(t);
  const assets = await render({ ...input, want: "assets" });
  assert.equal(assets.ok, true);
  assert.deepEqual(assets.assets.map(frame => frame.title), ["First frame", "Second frame"]);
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

test("uses the stored file's HTTP date only when valid", () => {
  assert.equal(savedTime("Wed, 23 Dec 2026 00:11:56 GMT"), "2026-12-23T00:11:56.000Z");
  assert.equal(savedTime("42"), null);
  assert.equal(savedTime(null), null);
});

test("retries an oversized PNG at 1x", async () => {
  const scales = [];
  const png = await pngWithinLimit(async scale => {
    scales.push(scale);
    return Buffer.alloc(scale === 2 ? 5 * MiB + 1 : 32);
  });
  assert.deepEqual(scales, [2, 1]);
  assert.equal(png.byteLength, 32);
});

test("retries at 1x if Core refuses 2x raster dimensions", async () => {
  const smallerPng = Buffer.alloc(32);
  assert.equal(await pngWithinLimit(async scale => {
    const dimensions = oversizedRaster(4100 * scale, 4100 * scale);
    if (dimensions) throw new RangeError(dimensions);
    return smallerPng;
  }), smallerPng);
  await assert.rejects(pngWithinLimit(async () => { throw new RangeError("unexpected"); }), /unexpected/);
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
  await assert.rejects(render({ ...input, want: "assets" }), /HTTP 502/);
  await imageClosed;
});
