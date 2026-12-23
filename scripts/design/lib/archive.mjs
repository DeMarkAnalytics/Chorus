import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const docs = (name) => join(repo, "docs", name);
/** As the repo names the file, when it is in the repo. */
const shown = (path) => (relative(repo, path).startsWith("..") ? path : relative(repo, path));

const explain = (problem) =>
  `${problem}

docs/design.pen is a read-only archive. The Chorus design lives in OpenPencil now, and only a designer
agent edits it. docs/design/README.md says where the documents are and how to ask for a design change.
Undo the change to design.pen.

The checksum may be updated in one case only: a merge from upstream Chorus changed design.pen. Update it
in that same pull request (cd docs && sha256sum design.pen > design.pen.sha256), and ask for a design
task as "Upstream merges" in docs/design/README.md describes.`;

/** Throws, with what to do about it, unless the archived design file is byte for byte the recorded one. */
export async function checkArchive({ pen = docs("design.pen"), record = docs("design.pen.sha256") } = {}) {
  // The line `sha256sum design.pen` prints, so `sha256sum -c` reads it too.
  const recorded = /^([0-9a-f]{64}) [ *]design\.pen\n$/.exec(await readFile(record, "utf8"))?.[1];
  if (!recorded) throw new Error(explain(`${shown(record)} must hold one line, as "sha256sum design.pen" prints it.`));
  const bytes = await readFile(pen).catch(() => null);
  if (!bytes) throw new Error(explain(`${shown(pen)} is missing.`));
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== recorded)
    throw new Error(explain(`${shown(pen)} has changed: its SHA-256 is ${actual}, and ${shown(record)} records ${recorded}.`));
}
