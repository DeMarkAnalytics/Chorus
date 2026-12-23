import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const isServer = (value) => typeof value === "string" && /^https?:$/.test(URL.parse(value)?.protocol ?? "");

/** The documents to copy, and what the last export recorded about each. Throws on anything it can't act on. */
export async function readList(path) {
  const list = JSON.parse(await readFile(path, "utf8"));
  const fail = (problem) => {
    throw new Error(`${path}: ${problem}`);
  };
  if (list.server !== null && !isServer(list.server)) fail('"server" is the address of OpenPencil, or null before the move');
  if (!Array.isArray(list.documents)) fail('"documents" must be a list');
  for (const d of list.documents) {
    const name = d.title || d.documentId || "a document";
    if (typeof d.title !== "string" || !d.title) fail("every document needs a title");
    if (!UUID.test(d.documentId)) fail(`${name}: "documentId" is the ID at the end of the document's address`);
    // A bare name, so a copy can only land in the folder the export writes to.
    if (typeof d.file !== "string" || !/^[a-z0-9][a-z0-9-]*\.fig$/.test(d.file)) fail(`${name}: "file" is a name such as tasks.fig`);
    if (d.revisionId !== null && !UUID.test(d.revisionId)) fail(`${name}: "revisionId" is set by the export, or null`);
    if (d.copiedAt !== null && !DAY.test(d.copiedAt)) fail(`${name}: "copiedAt" is set by the export, or null`);
  }
  for (const key of ["documentId", "file"]) {
    const values = list.documents.map((d) => d[key]);
    const twice = values.find((value, index) => values.indexOf(value) !== index);
    if (twice) fail(`${twice} is listed twice`);
  }
  if (list.documents.length > 0 && list.server === null) fail('"server" is missing');
  return list;
}

export const writeList = (path, list) => writeFile(path, `${JSON.stringify(list, null, 2)}\n`);

/**
 * Copies every listed document whose saved version is not the one already copied. `download` turns what
 * the server says about a document into the bytes of its .fig. `onCopied` runs after each new copy, so
 * a run that stops halfway has recorded what it wrote.
 */
export async function exportDocuments(cloud, list, folder, { download, today, onCopied }) {
  const results = [];
  for (const entry of list.documents) {
    const path = join(folder, entry.file);
    const copied = await copy(cloud, entry, path, download).catch((error) => {
      throw new Error(`${entry.title} was not copied`, { cause: error });
    });
    if (copied) {
      entry.revisionId = copied;
      entry.copiedAt = today;
      await onCopied(entry);
    }
    results.push({ title: entry.title, file: entry.file, copied: Boolean(copied) });
  }
  return results;
}

/** The revision now in `path`, or null when the copy there already holds the saved version. */
async function copy(cloud, entry, path, download) {
  const saved = await cloud.getDocument(entry.documentId);
  if (saved.revisionId === entry.revisionId && existsSync(path)) return null;
  const bytes = await download(saved);
  // Not straight onto the old copy: a write that stops halfway would leave neither.
  await writeFile(`${path}.part`, bytes);
  await rename(`${path}.part`, path);
  return saved.revisionId;
}

/** What the release notes say about the copies. */
export function releaseNotes(list, folder) {
  if (list.documents.length === 0) return "";
  const lines = list.documents.map((d) =>
    d.copiedAt ? `- ${d.title} (\`${d.file}\`): last updated ${d.copiedAt}` : `- ${d.title}: no copy yet`,
  );
  return `### Design copies\n\nBackups of the OpenPencil design documents, in \`${folder}/\`.\n\n${lines.join("\n")}\n`;
}

export const today = () => new Date().toISOString().slice(0, 10);
