import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LIST_KEYS = ["documents"];
const ENTRY_KEYS = ["title", "documentId", "file", "revisionId", "copiedAt"];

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
  const unknownKey = (object, known) => Object.keys(object).find((key) => !known.includes(key));
  const extra = unknownKey(list, LIST_KEYS);
  if (extra !== undefined) fail(`"${extra}" does not belong in the list`);
  if (!Array.isArray(list.documents)) fail('"documents" must be a list');
  for (const d of list.documents) {
    const name = d.title || d.documentId || "a document";
    if (typeof d.title !== "string" || !d.title) fail("every document needs a title");
    const extra = unknownKey(d, ENTRY_KEYS);
    if (extra !== undefined) fail(`${name}: "${extra}" does not belong in a document's entry`);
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
 * Copies every listed document whose design is not the one already copied. `download` turns what the server says about
 * a document into the bytes of its .fig, `sameDesign` compares two of those, and `write` puts them in a file.
 * `onChanged` saves the list, after each new copy too, so a run that stops halfway has recorded what it wrote.
 * `progress` counts the copies written and the ones recorded, for `leftBehind` when the run stops.
 *
 * Each result has an `outcome`: "copied", "same version" or "same design". A copy made because the comparison failed
 * has that error as `notCompared`.
 */
export async function exportDocuments(
  cloud,
  list,
  folder,
  { download, sameDesign, write, onChanged, progress = { written: 0, recorded: 0 }, today = new Date().toISOString().slice(0, 10) },
) {
  const results = [];
  for (const entry of list.documents) {
    const path = join(folder, entry.file);
    const { revisionId, ...result } = await copy(cloud, entry, path, { download, sameDesign, write, onChanged }).catch((error) => {
      throw new Error(`${entry.title} was not copied`, { cause: error });
    });
    if (result.outcome === "copied") {
      progress.written += 1;
      entry.revisionId = revisionId;
      entry.copiedAt = today;
      await onChanged().catch((error) => {
        throw new Error(`${entry.title} was copied to ${entry.file}, but that could not be recorded`, { cause: error });
      });
      progress.recorded += 1;
    } else if (result.outcome === "same design") {
      entry.revisionId = revisionId;
      await onChanged().catch((error) => {
        throw new Error(`${entry.title} has the same design as its copy, but its new version could not be recorded`, { cause: error });
      });
    }
    results.push({ title: entry.title, file: entry.file, ...result });
  }
  return results;
}

/** What the export did with one document, on one line. `why` puts an error in words. */
export function resultLine({ title, file, outcome, notCompared }, why) {
  if (outcome === "same version") return `${title}: unchanged, skipped`;
  if (outcome === "same design") return `${title}: saved again with the same design, skipped`;
  return `${title}: wrote ${file}${notCompared ? `, because it could not be compared with the last copy: ${why(notCompared)}` : ""}`;
}

/** What a run that stopped has changed, for whoever runs the export again. */
export function leftBehind({ written, recorded }) {
  if (written === 0) return "No copy was changed.";
  if (written > recorded) return `Copies written before this: ${written}. The last one could not be recorded: run the export again once the list can be written.`;
  return `Copies written before this: ${written}. They are recorded, so run the export again to finish.`;
}

/** Brings the copy in `path` up to date, and says how, with the revision whose design is now there. */
async function copy(cloud, entry, path, { download, sameDesign, write, onChanged }) {
  const saved = await cloud.getDocument(entry.documentId);
  const { revisionId } = saved;
  const exists = existsSync(path);
  if (revisionId === entry.revisionId && exists) return { outcome: "same version", revisionId };
  const bytes = await download(saved);
  let notCompared;
  // Without a recorded revision the file may be from a run that stopped, so its date can't be trusted.
  if (exists && entry.revisionId !== null && entry.copiedAt !== null) {
    try {
      if (await sameDesign(await readFile(path), bytes)) return { outcome: "same design", revisionId };
    } catch (error) {
      notCompared = error;
    }
  }
  // Until the new copy is recorded the list names no revision, so a run that stops here copies again.
  if (entry.revisionId !== null) {
    entry.revisionId = null;
    await onChanged();
  }
  await write(path, bytes);
  return { outcome: "copied", revisionId, ...(notCompared && { notCompared }) };
}

/** What the release notes say about the copies. */
export function releaseNotes(list, folder) {
  const lines = list.documents.map((d) =>
    d.copiedAt ? `- ${d.title} (\`${d.file}\`): last updated ${d.copiedAt}` : `- ${d.title}: no copy yet`,
  );
  return `### Design copies\n\nBackups of the OpenPencil design documents, in \`${folder}/\`.\n\n${lines.join("\n")}\n`;
}
