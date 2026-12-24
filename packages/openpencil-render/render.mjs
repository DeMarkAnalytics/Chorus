import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stdin, stdout } from "node:process";
import { CloudAPIError, createCloudAPIClient, downloadCloudDocument } from "@open-pencil/cloud/client";
import { CLOUD_API_MAX_BODY_BYTES, sendsTokenSafely } from "@open-pencil/cloud/contract";
import { tailwindJSXFormat } from "@open-pencil/core/io";
import { exportDesignTokens } from "@open-pencil/core/io/formats/design-tokens";
import { parseFigFile } from "@open-pencil/core/io/formats/fig";
import { exportBounds, MAX_RASTER_PIXELS, oversizedRaster, rasterSize, renderNodesToImage, withHeadlessExport } from "@open-pencil/core/io/formats/raster";
import { documentFontStatus, withTextInkMeasurer } from "@open-pencil/core/text";
import { installFonts } from "./fonts.mjs";

const MiB = 1024 * 1024;
// Download verification, archive assembly, and graph parsing can hold several copies of these bytes.
const maxStoredBytes = 384 * MiB;
const transparentPixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=",
  "base64",
);
// A page or frame too large to store at 1x is drawn at about these pixel counts instead. The library draws an
// image of up to a quarter of its limit at twice the size and shrinks it, which takes as much memory as the
// limit itself. The largest count is one pixel over that quarter, so it is drawn once at its own size and
// leaves memory for a document that is itself large.
const reducedPixels = [MAX_RASTER_PIXELS / 4 + 1, 2048 * 2048, 1024 * 1024];
const frameId = /^\d+:\d+$/;
// A component is drawn and exported the way a frame is.
const snapshotTypes = new Set(["FRAME", "COMPONENT", "COMPONENT_SET"]);
const failure = (code, message) => ({ ok: false, code, message });

// Names a layer. Layers that share a name also get their ID, which fits the client's 240 characters.
function layerTitles(graph, pages) {
  const nameOf = node => node.name.trim().slice(0, 200);
  const uses = new Map();
  const pending = pages.flatMap(page => page.childIds);
  while (pending.length) {
    const node = graph.getNode(pending.pop());
    if (!node) continue;
    if (snapshotTypes.has(node.type) && frameId.test(node.id)) uses.set(nameOf(node), (uses.get(nameOf(node)) ?? 0) + 1);
    for (const childId of node.childIds) pending.push(childId);
  }
  return nodeId => {
    const name = nameOf(graph.getNode(nodeId));
    return name && uses.get(name) > 1 ? `${name} · ${nodeId}` : name;
  };
}
const notSaved = () => failure("never_saved", "This document has no saved version yet");
// Chorus logs the code of a failure, so each is a fixed word and never text from an error.
const upstream = code => failure(code, "OpenPencil could not render the saved document");

// Node's X.509 verification codes.
const certificateCode = /CERT|CRL|^UNABLE_TO_|^HOSTNAME_MISMATCH$|^INVALID_(?:CA|PURPOSE)$|^PATH_LENGTH_EXCEEDED$/;
const causes = function* (error) {
  for (let cause = error, depth = 0; cause instanceof Object && depth < 8; cause = cause.cause, depth++) yield cause;
};
const failedStage = new WeakMap();

// Records which step an error came from without changing the error. The innermost step wins.
async function stage(name, run) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Object && !failedStage.has(error)) failedStage.set(error, name);
    throw error;
  }
}

// Only a request that got no response is a network failure. An untrusted certificate is its own kind, and
// the caller names it: OpenPencil chooses the storage address, so a storage host's certificate is told apart
// in the log only and never in what the person is shown.
// A redirect is an answer, and it is never followed, so the token and the request stay at the address asked.
async function send(input, init, untrustedCode) {
  let response;
  try {
    response = await fetch(input, { ...init, redirect: "manual" });
  } catch (error) {
    const untrusted = [...causes(error)].some(cause => typeof cause.code === "string" && certificateCode.test(cause.code));
    if (error instanceof Object) failedStage.set(error, untrusted ? untrustedCode : "network");
    throw error;
  }
  if (response.type !== "opaqueredirect" && (response.status < 300 || response.status > 399)) return response;
  await response.body?.cancel();
  const redirected = new Error("OpenPencil answered with a redirect");
  failedStage.set(redirected, "redirect");
  throw redirected;
}

export function failureOf(error) {
  if (error instanceof CloudAPIError) {
    if (error.status === 401 || error.status === 403) {
      return failure("auth", "Check the OpenPencil token and document permissions");
    }
    if (error.status === 404) return failure("not_found", "OpenPencil resource not found");
    return { ...upstream("api_status"), status: error.status };
  }
  // A library can wrap the error a step recorded.
  const code = [...causes(error)].map(cause => failedStage.get(cause)).findLast(Boolean) ?? "unknown";
  if (code === "certificate") return failure("certificate", "Chorus does not trust the OpenPencil server's certificate");
  return upstream(code);
}

export function savedTime(header) {
  if (!header) return null;
  const date = new Date(header);
  return date.toUTCString() === header ? date.toISOString() : null;
}

async function limitBody(response, limit) {
  if (!response.body) return response;
  if (Number(response.headers.get("content-length")) > limit) {
    await response.body.cancel();
    throw new Error("OpenPencil response exceeds its expected size");
  }
  let bytes = 0;
  const body = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > limit) controller.error(new Error("OpenPencil response exceeds its expected size"));
      else controller.enqueue(chunk);
    },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function downloadRevision({ baseUrl, token, documentId }) {
  const apiUrl = new URL(baseUrl + "/api");
  if (!sendsTokenSafely(apiUrl)) {
    return failure("insecure_endpoint", "OpenPencil rendering requires HTTPS or a literal loopback IP");
  }
  const client = createCloudAPIClient(apiUrl.href, {
    accessToken: token,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== apiUrl.origin || !url.pathname.startsWith(apiUrl.pathname + "/")) {
        throw new Error("Unexpected OpenPencil API address");
      }
      const response = await send(input, { ...init, credentials: "omit" }, "certificate");
      return limitBody(response, CLOUD_API_MAX_BODY_BYTES);
    },
  });

  let download;
  try {
    download = await client.getDocument(documentId);
  } catch (error) {
    if (!(error instanceof CloudAPIError) || error.status !== 404) throw error;
    const summary = await client.getDocumentSummary(documentId);
    if (summary.currentRevisionId === null) return notSaved();
    throw error;
  }
  if (download.document.id !== documentId) return upstream("wrong_document");

  const byteTotal = download.images.reduce((total, image) => total + image.byteSize, download.byteSize);
  if (byteTotal > maxStoredBytes) {
    return failure("document_too_large", "The OpenPencil revision and its images exceed the renderer's 384 MiB download limit");
  }

  const expectedBytes = new Map(download.images.map(image => [image.download.url, image.byteSize]));
  expectedBytes.set(download.download.url, download.byteSize);
  const restrictions = process.env.OPENPENCIL_RENDER_STORAGE_ORIGINS;
  const storageOrigins = restrictions === undefined ? null : new Set([
    apiUrl.origin, ...restrictions.split(",").filter(value => value.trim()).map(value => new URL(value.trim()).origin),
  ]);
  const localCloud = sendsTokenSafely(`http://${apiUrl.host}`);
  for (const address of expectedBytes.keys()) {
    const url = new URL(address);
    if (url.username || url.password ||
        !(url.protocol === "https:" || localCloud && sendsTokenSafely(url)) ||
        storageOrigins && !storageOrigins.has(url.origin)) {
      return failure("untrusted_storage", "OpenPencil returned a storage address outside the allowed origins or transport");
    }
  }

  let savedAt = null;
  const objectAbort = new AbortController();
  let bytes;
  try {
    bytes = await stage("storage", () => downloadCloudDocument(download, async (input, init) => {
      // The pinned Cloud storage driver signs GETs in the URL and supplies no request headers.
      const response = await send(input, { signal: init.signal, credentials: "omit" }, "storage_certificate");
      if (!response.ok) {
        await response.body?.cancel();
        return response;
      }
      if (input === download.download.url) savedAt = savedTime(response.headers.get("last-modified"));
      return limitBody(response, expectedBytes.get(input) ?? 0);
    }, { signal: objectAbort.signal }));
  } catch (error) {
    objectAbort.abort();
    throw error;
  }
  return { ok: true, bytes, revisionId: download.revisionId, savedAt };
}

// `bounds` is what the design covers at 1x. `reduced` says which limit the 1x image was over.
export async function pngWithinLimit(render, bounds) {
  const sizeAt = scale => bounds ? rasterSize(bounds, scale) : { width: 0, height: 0 };
  const fits = scale => !oversizedRaster(sizeAt(scale).width, sizeAt(scale).height);
  // An image is never smaller than its scaled bounds, so each reduced image has at least its pixel count.
  const area = bounds ? (bounds.maxX - bounds.minX) * (bounds.maxY - bounds.minY) : 0;
  const scales = [2, 1, ...reducedPixels.map(pixels => Math.sqrt(pixels / area)).filter(scale => scale < 1)];
  let reduced = fits(1) ? undefined : "image_reduced_pixel_limit";
  // The size is known before drawing, so a scale the library would refuse is never tried.
  for (const scale of scales.filter(fits)) {
    try {
      const png = await render(scale);
      if (png && png.byteLength <= 5 * MiB) return { png, ...(reduced && { reduced }) };
      if (png && scale === 1) reduced = "image_reduced_byte_limit";
    } catch (error) {
      // The library measures again when it draws. Treat its refusal like a size that does not fit.
      if (!(error instanceof RangeError) || !error.message.startsWith(`An image can hold at most ${MAX_RASTER_PIXELS} pixels;`)) {
        throw error;
      }
      if (scale === 1) reduced = "image_reduced_pixel_limit";
    }
  }
  return null;
}

export function codeWithinLimit(code) {
  return Buffer.byteLength(code) <= MiB ? code : null;
}

function renderTarget(graph, pages, nodeId) {
  if (nodeId === undefined) {
    const page = pages[0];
    return page && { target: { scope: "page", pageId: page.id }, pageId: page.id, nodeIds: page.childIds };
  }
  const node = graph.getNode(nodeId);
  if (!snapshotTypes.has(node?.type)) return undefined;
  const page = graph.closest(nodeId, layer => layer.type === "CANVAS");
  if (!pages.some(candidate => candidate.id === page?.id)) return undefined;
  return { target: { scope: "node", nodeId }, pageId: page.id, nodeIds: [nodeId] };
}

function pageRenderer(graph, selections) {
  const nodesByPage = new Map();
  for (const selection of selections) {
    if (!selection) continue;
    const { pageId, nodeIds } = selection;
    const nodes = nodesByPage.get(pageId) ?? new Set();
    for (const id of nodeIds) nodes.add(id);
    nodesByPage.set(pageId, nodes);
  }
  const preparedPages = new Set();

  return ({ target, pageId, nodeIds }) => withHeadlessExport(async (renderer, canvasKit) => {
    // OpenPencil prepares fonts and recomputes the entire page's layout here.
    if (!preparedPages.has(pageId)) {
      await renderer.prepareForExport(graph, pageId, [...nodesByPage.get(pageId)]);
      preparedPages.add(pageId);
    }
    // The library sizes an image by the ink of its text, so the same measure is in place here.
    const measured = run => withTextInkMeasurer(node => renderer.measureTextInk(node), run);
    const bounds = measured(() => exportBounds(graph, nodeIds));
    return pngWithinLimit(scale => measured(() => {
      const png = renderNodesToImage(canvasKit, renderer, graph, pageId, nodeIds, {
        scale, format: "PNG", trimTransparent: target.scope === "page",
      });
      if (png || target.scope === "node") return png;
      // A page can have layers and still have nothing visible to draw.
      const size = bounds && rasterSize(bounds, scale);
      return size?.width && size.height ? null : transparentPixel;
    }), bounds);
  });
}

async function renderOne(graph, selection, { nodeId, want }, index, outDir, tokens, imageFor, titleOf) {
  if (!selection) {
    return failure(nodeId ? "frame_not_found" : "no_page", nodeId ? "OpenPencil frame not found in the saved document" : "OpenPencil document has no page");
  }

  const { target, nodeIds } = selection;
  const files = {};
  const warnings = [];
  if (want.includes("image")) {
    const image = nodeIds.length ? await imageFor(selection) : { png: transparentPixel };
    if (!image) return failure("image_unavailable", "OpenPencil could not draw an image of this design");
    if (image.reduced) warnings.push(image.reduced);
    files.image = `${index}.png`;
    await writeFile(join(outDir, files.image), image.png);
    if (!documentFontStatus(graph, nodeIds).faithful) warnings.push("font_substitutions");
  }
  if (want.includes("tokens")) files.tokens = tokens;
  if (want.includes("code")) {
    const { data } = await tailwindJSXFormat.exportContent({ graph, target });
    const code = codeWithinLimit(data);
    if (code === null) warnings.push("code_too_large");
    else {
      files.code = `${index}.jsx`;
      await writeFile(join(outDir, files.code), code);
    }
  }
  return { ok: true, files, warnings, ...(nodeId && { title: titleOf(nodeId) }) };
}

// Lists the frames placed on a page or in a section. A frame inside another frame is part of that design.
// `nodeId` adds one other layer that can be linked: a nested frame or a component.
function listFrames(graph, pages, nodeId) {
  const titleOf = layerTitles(graph, pages);
  const assets = [];
  const pending = pages.toReversed();
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "FRAME") {
      if (frameId.test(node.id)) assets.push({ nodeId: node.id, title: titleOf(node.id) || node.id });
      continue;
    }
    for (const childId of node.childIds.toReversed()) {
      const child = graph.getNode(childId);
      if (child?.type === "FRAME" || child?.type === "SECTION") pending.push(child);
    }
  }
  if (nodeId && !assets.some(asset => asset.nodeId === nodeId) && renderTarget(graph, pages, nodeId)) {
    assets.push({ nodeId, title: titleOf(nodeId) || nodeId });
  }
  return { ok: true, assets };
}

export async function render(input) {
  const { bytes, revisionId, savedAt, ...status } = await stage("download", () => downloadRevision(input));
  if (!status.ok) return status;

  const graph = await stage("unreadable_document", () => parseFigFile(bytes.buffer));
  const pages = graph.getPages();
  if (input.want === "assets") return { ...listFrames(graph, pages, input.nodeId), revisionId };

  installFonts();
  const requests = input.targets ?? [{ nodeId: input.nodeId, want: input.want }];
  let tokens;
  if (requests.some(({ want }) => want.includes("tokens"))) {
    const files = await stage("tokens_failed", () => exportDesignTokens(graph).files);
    const json = JSON.stringify(Object.fromEntries(files.map(file => [file.path, file.content])));
    if (Buffer.byteLength(json) > MiB) return failure("tokens_too_large", "OpenPencil design tokens exceed the 1 MiB limit");
    tokens = "tokens.json";
    await writeFile(join(input.outDir, tokens), json);
  }

  const selections = requests.map(({ nodeId }) => renderTarget(graph, pages, nodeId));
  const imageFor = pageRenderer(graph, selections.filter((_, index) => requests[index].want.includes("image")));
  const titleOf = layerTitles(graph, pages);
  const results = [];
  for (const [index, request] of requests.entries()) {
    try {
      results.push(await renderOne(graph, selections[index], request, index, input.outDir, tokens, imageFor, titleOf));
    } catch {
      results.push(upstream("render_failed"));
    }
  }
  if (input.targets) return { ok: true, revisionId, savedAt, results };
  const [result] = results;
  return result.ok ? { ...result, revisionId, savedAt } : result;
}

if (import.meta.main) {
  try {
    const chunks = [];
    for await (const chunk of stdin) chunks.push(chunk);
    stdout.write(JSON.stringify(await render(JSON.parse(Buffer.concat(chunks).toString("utf8")))));
  } catch (error) {
    stdout.write(JSON.stringify(failureOf(error)));
  }
}
