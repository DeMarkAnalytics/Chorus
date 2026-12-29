import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Where a token sent to the OpenPencil server at `value` goes: scheme, host and port as the URL parser reads them, not
 * the text as typed. Null when `value` can't be that server's address, or has a user name or password in it.
 */
export function serverOrigin(value) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  return url.origin;
}

/** The documents to copy, and what the last export recorded about each. Throws on anything it can't act on. */
export async function readList(path) {
  const list = JSON.parse(await readFile(path, "utf8"));
  const fail = (problem) => {
    throw new Error(`${path}: ${problem}`);
  };
  if (list === null || typeof list !== "object") fail('the list is an object with "documents"');
  // The repository is public and names no server: the export gets the address from --server.
  if ("server" in list) fail('"server" does not belong in the list; give the address with --server');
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
  return list;
}

export const writeList = (path, list, write = writeFile) => write(path, `${JSON.stringify(list, null, 2)}\n`);

/**
 * Copies every listed document whose saved version is not the one already copied. `download` turns what
 * the server says about a document into the bytes of its .fig, and `write` puts them in a file. `onCopied`
 * runs after each new copy, so a run that stops halfway has recorded what it wrote. `progress` counts the
 * copies written and the ones recorded, for `leftBehind` when the run stops.
 */
export async function exportDocuments(
  cloud,
  list,
  folder,
  { download, write, onCopied, progress = { written: 0, recorded: 0 }, today = new Date().toISOString().slice(0, 10) },
) {
  const results = [];
  for (const entry of list.documents) {
    const path = join(folder, entry.file);
    const copied = await copy(cloud, entry, path, { download, write }).catch((error) => {
      throw new Error(`${entry.title} was not copied`, { cause: error });
    });
    if (copied) {
      progress.written += 1;
      entry.revisionId = copied;
      entry.copiedAt = today;
      await onCopied().catch((error) => {
        throw new Error(`${entry.title} was copied to ${entry.file}, but that could not be recorded`, { cause: error });
      });
      progress.recorded += 1;
    }
    results.push({ title: entry.title, file: entry.file, copied: Boolean(copied) });
  }
  return results;
}

/** What a run that stopped has changed, for whoever runs the export again. */
export function leftBehind({ written, recorded }) {
  if (written === 0) return "No copy was changed.";
  if (written > recorded) return `Copies written before this: ${written}. The last one could not be recorded: run the export again once the list can be written.`;
  return `Copies written before this: ${written}. They are recorded, so run the export again to finish.`;
}

/** The revision now in `path`, or null when the copy there already holds the saved version. */
async function copy(cloud, entry, path, { download, write }) {
  const saved = await cloud.getDocument(entry.documentId);
  if (saved.revisionId === entry.revisionId && existsSync(path)) return null;
  await write(path, await download(saved));
  return saved.revisionId;
}

/** What the release notes say about the copies. */
export function releaseNotes(list, folder) {
  const lines = list.documents.map((d) =>
    d.copiedAt ? `- ${d.title} (\`${d.file}\`): last updated ${d.copiedAt}` : `- ${d.title}: no copy yet`,
  );
  return `### Design copies\n\nBackups of the OpenPencil design documents, in \`${folder}/\`.\n\n${lines.join("\n")}\n`;
}
