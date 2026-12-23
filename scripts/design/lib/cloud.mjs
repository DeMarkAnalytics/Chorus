import { readFile, stat } from "node:fs/promises";

import {
  createCloudAPIClient,
  discoverCloud,
  downloadCloudLibrary,
  prepareCloudDocument,
  publishCloudLibrary,
  saveCloudDocument,
} from "@open-pencil/cloud/client";

import { decodeRevision, KIT_LIBRARY } from "./kit.mjs";
import { causes } from "./report.mjs";

/** The token in a file that only its owner can read. Never put the token itself in a message. */
export async function readToken(path) {
  const { mode } = await stat(path);
  if (mode & 0o077) throw new Error(`${path} can be read by other users; run: chmod 600 ${path}`);
  const token = (await readFile(path, "utf8")).trim();
  // A line break inside would make the HTTP client fail with an error that quotes the token.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error(`${path} must hold only the token, on one line`);
  return token;
}

// How a request fails when nothing answers at the address.
const NO_ANSWER = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/**
 * Whether discovery failed because the server is down, which is the one failure worth trying again later.
 * The client calls every failed request "unreachable", so that also covers a certificate this machine
 * doesn't trust and a host name that doesn't exist. Waiting fixes neither. A name lookup that failed for
 * now (EAI_AGAIN) is worth trying again.
 */
function isDown(error) {
  if (error.reason !== "unreachable") return false;
  // An answer with a 5xx status: the client gives that error no cause.
  if (!error.cause) return true;
  return [...causes(error.cause)].some((e) => NO_ANSWER.has(e.code) || e.name === "TimeoutError");
}

export async function connect(server, tokenFile) {
  const accessToken = await readToken(tokenFile);
  const { apiURL } = await discoverCloud(server).catch((error) => {
    throw new Error(`OpenPencil at ${server} ${isDown(error) ? "can't be reached" : "can't be used"}`, { cause: error });
  });
  if (new URL(apiURL).origin !== new URL(server).origin)
    throw new Error(`${server} says its API is at ${apiURL}. Use that address as the server if you trust it with the token`);
  return createCloudAPIClient(apiURL, { accessToken });
}

const documentURL = (server, id) => new URL(`/documents/${id}`, server).href;

/** Throws before anything is written if an upload would replace work already on the server. */
export async function planUpload(cloud, workspaceId, documents, { replace, revisionId, previousRevisionId }) {
  const existing = await cloud.listDocuments(workspaceId);
  const plan = documents.map((document) => {
    const matches = existing.filter((d) => d.name === document.title);
    if (matches.length > 1) throw new Error(`The workspace has ${matches.length} documents named ${document.title}`);
    return { ...document, existing: matches[0] };
  });
  const saved = plan.filter((d) => d.existing?.currentRevisionId);
  if (saved.length > 0 && !replace)
    throw new Error(
      `These documents already have a saved version; pass --replace to save over them:\n- ` +
        saved.map((d) => d.title).join("\n- "),
    );
  const kit = (await cloud.listWorkspaceLibraries(workspaceId)).find((l) => l.libraryId === KIT_LIBRARY.libraryId);
  const published = kit?.revisionId === revisionId;
  if (kit && !published && kit.revisionId !== previousRevisionId)
    throw new Error(
      `${KIT_LIBRARY.libraryId} is already published at ${kit.revisionId}. Convert again with ` +
        `--previous-revision ${kit.revisionId}, so the areas link to the version that follows it.`,
    );
  if (!kit && previousRevisionId) throw new Error(`${KIT_LIBRARY.libraryId} is not published yet, so it has no previous version`);
  const kitDocument = plan.find((d) => d.kit).existing;
  if (kit && kit.documentId !== kitDocument?.id)
    throw new Error(`${KIT_LIBRARY.libraryId} belongs to document ${kit.documentId}, which is not the one named ${KIT_LIBRARY.name}`);
  return { plan, published };
}

async function save(cloud, workspaceId, { title, path, existing }) {
  const target = existing ?? (await cloud.createDocument(workspaceId, { name: title }));
  return saveCloudDocument({
    cloud,
    documentId: target.id,
    document: await prepareCloudDocument(new Uint8Array(await readFile(path))),
    name: title,
    kind: "design",
    baseRevision: target.currentRevisionId ?? null,
    objectFetch: fetch,
  });
}

async function publishKit(cloud, workspaceId, documentId, json) {
  const { manifest } = decodeRevision(json);
  const version = await cloud.saveDocumentVersion(documentId, { name: manifest.name });
  await publishCloudLibrary({
    cloud,
    documentId,
    versionId: version.id,
    bytes: new TextEncoder().encode(json),
    library: {
      libraryId: manifest.libraryId,
      revisionId: manifest.revisionId,
      previousRevisionId: manifest.previousRevisionId,
      name: manifest.name,
      assetCount: manifest.assets.length,
    },
    objectFetch: fetch,
  });
  const download = await cloud.getWorkspaceLibrary(workspaceId, manifest.libraryId);
  const stored = decodeRevision(new TextDecoder().decode(await downloadCloudLibrary(download, fetch)));
  if (stored.manifest.revisionId !== manifest.revisionId) throw new Error("The server published a different kit");
}

/** Saves every document, the kit first and published, so no area opens before its library exists. */
export async function uploadAll(cloud, server, workspaceId, { plan, published }, libraryJSON, uploaded, onSaved) {
  for (const document of [...plan].sort((a, b) => Number(b.kit) - Number(a.kit))) {
    const saved = await save(cloud, workspaceId, document);
    uploaded[document.area] = {
      documentId: saved.id,
      revisionId: saved.currentRevisionId,
      url: documentURL(server, saved.id),
    };
    await onSaved(document);
    if (document.kit && !published) await publishKit(cloud, workspaceId, saved.id, libraryJSON);
  }
}
