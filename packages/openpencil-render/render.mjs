import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stdin, stdout } from "node:process";
import { CloudAPIError, createCloudAPIClient, downloadCloudDocument } from "@open-pencil/cloud/client";
import { sendsTokenSafely } from "@open-pencil/cloud/contract";
import { tailwindJSXFormat } from "@open-pencil/core/io";
import { exportDesignTokens } from "@open-pencil/core/io/formats/design-tokens";
import { parseFigFile } from "@open-pencil/core/io/formats/fig";
import { MAX_RASTER_PIXELS, renderNodesToImage, withHeadlessExport } from "@open-pencil/core/io/formats/raster";
import { documentFontStatus, withTextInkMeasurer } from "@open-pencil/core/text";
import { installFonts } from "./fonts.mjs";

const MiB = 1024 * 1024;
const frameId = /^\d+:\d+$/;
const failure = (code, message) => ({ ok: false, code, message });
const notSaved = () => failure("never_saved", "This document has no saved version yet");
const upstream = () => failure("upstream", "OpenPencil could not render the saved document");

function cloudFailure(error) {
  if (error instanceof CloudAPIError) {
    if (error.status === 401 || error.status === 403) {
      return failure("auth", "Check the OpenPencil token and document permissions");
    }
    if (error.status === 404) return failure("not_found", "OpenPencil resource not found");
  }
  return upstream();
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
      const response = await fetch(input, { ...init, credentials: "omit", redirect: "error" });
      return limitBody(response, 8 * MiB);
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
  if (download.document.id !== documentId) return upstream();

  const expectedBytes = new Map(download.images.map(image => [image.download.url, image.byteSize]));
  expectedBytes.set(download.download.url, download.byteSize);
  let savedAt = null;
  const bytes = await downloadCloudDocument(download, async (input, init) => {
    const url = new URL(input);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Invalid OpenPencil storage address");
    }
    const headers = new Headers(init.headers);
    headers.delete("authorization");
    const response = await fetch(url, { ...init, headers, credentials: "omit", redirect: "error" });
    if (!response.ok) {
      await response.body?.cancel();
      return response;
    }
    if (input === download.download.url) savedAt = savedTime(response.headers.get("last-modified"));
    return limitBody(response, expectedBytes.get(input) ?? 0);
  });
  return { ok: true, bytes, revisionId: download.revisionId, savedAt };
}

export async function pngWithinLimit(render) {
  for (const scale of [2, 1]) {
    try {
      const png = await render(scale);
      if (png && png.byteLength <= 5 * MiB) return png;
    } catch (error) {
      if (!(error instanceof RangeError) || !error.message.startsWith(`An image can hold at most ${MAX_RASTER_PIXELS} pixels;`)) {
        throw error;
      }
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
  if (node?.type !== "FRAME") return undefined;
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
    return pngWithinLimit(scale => withTextInkMeasurer(
      node => renderer.measureTextInk(node),
      () => renderNodesToImage(canvasKit, renderer, graph, pageId, nodeIds, {
        scale, format: "PNG", trimTransparent: target.scope === "page",
      }),
    ));
  });
}

async function renderOne(graph, selection, { nodeId, want }, index, outDir, tokens, imageFor) {
  if (!selection) {
    return failure(nodeId ? "frame_not_found" : "no_page", nodeId ? "OpenPencil frame not found in the saved document" : "OpenPencil document has no page");
  }

  const { target, nodeIds } = selection;
  const files = {};
  const warnings = [];
  if (want.includes("image")) {
    // A blank page has no export bounds. Render a transparent pixel as its preview.
    const png = nodeIds.length
      ? await imageFor(selection)
      : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=", "base64");
    if (!png) return failure("image_unavailable", "OpenPencil image could not be rendered within the 5 MiB limit");
    files.image = `${index}.png`;
    await writeFile(join(outDir, files.image), png);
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
  return { ok: true, files, warnings };
}

function listFrames(graph, pages) {
  const assets = [];
  const pending = pages.toReversed();
  while (pending.length) {
    const node = pending.pop();
    if (node.type === "FRAME" && frameId.test(node.id)) {
      assets.push({ nodeId: node.id, title: node.name.slice(0, 240) || node.id });
    }
    for (const childId of node.childIds.toReversed()) {
      const child = graph.getNode(childId);
      if (child) pending.push(child);
    }
  }
  return { ok: true, assets };
}

export async function render(input) {
  const { bytes, revisionId, savedAt, ...status } = await downloadRevision(input);
  if (!status.ok) return status;

  const graph = await parseFigFile(bytes.buffer);
  const pages = graph.getPages();
  if (input.want === "assets") return listFrames(graph, pages);

  installFonts();
  const requests = input.targets ?? [{ nodeId: input.nodeId, want: input.want }];
  let tokens;
  if (requests.some(({ want }) => want.includes("tokens"))) {
    const json = JSON.stringify(Object.fromEntries(exportDesignTokens(graph).files.map(file => [file.path, file.content])));
    if (Buffer.byteLength(json) > MiB) return failure("tokens_too_large", "OpenPencil design tokens exceed the 1 MiB limit");
    tokens = "tokens.json";
    await writeFile(join(input.outDir, tokens), json);
  }

  const selections = requests.map(({ nodeId }) => renderTarget(graph, pages, nodeId));
  const imageFor = pageRenderer(graph, selections.filter((_, index) => requests[index].want.includes("image")));
  const results = [];
  for (const [index, request] of requests.entries()) {
    try {
      results.push(await renderOne(graph, selections[index], request, index, input.outDir, tokens, imageFor));
    } catch {
      results.push(upstream());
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
    stdout.write(JSON.stringify(cloudFailure(error)));
  }
}
