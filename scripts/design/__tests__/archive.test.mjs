import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkArchive } from "../lib/archive.mjs";
import { fixture } from "./helpers.mjs";

describe("design.pen archive", () => {
  let root;
  let pen;
  let record;
  let original;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "design-archive-"));
    pen = join(root, "design.pen");
    record = join(root, "design.pen.sha256");
    original = await readFile(fixture("small.pen"));
    await writeFile(pen, original);
    await writeFile(record, `${createHash("sha256").update(original).digest("hex")}  design.pen\n`);
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  // The message of a failure here is the instruction to whoever changed the file.
  it("docs/design.pen is the recorded file, byte for byte", () => checkArchive());

  it("passes an unchanged file", async () => {
    await expect(checkArchive({ pen, record })).resolves.toBeUndefined();
  });

  it("fails on one changed byte, and says where designs live and when the checksum may change", async () => {
    const changed = Buffer.from(original);
    changed[changed.length - 2] ^= 1;
    const other = join(root, "changed.pen");
    await writeFile(other, changed);
    const error = await checkArchive({ pen: other, record }).catch((e) => e);
    expect(error.message).toMatch(/has changed: its SHA-256 is [0-9a-f]{64}/);
    expect(error.message).toMatch(/lives in OpenPencil now, and only a designer\s+agent edits it/);
    expect(error.message).toContain("docs/design/README.md says where the documents are and how to ask");
    expect(error.message).toMatch(/one case only: a merge from upstream Chorus changed design\.pen/);
    expect(error.message).toContain('follow "Upstream merges" in docs/design/README.md');
  });

  it("fails when the file or a readable record is missing", async () => {
    await expect(checkArchive({ pen: join(root, "none.pen"), record })).rejects.toThrow(/none\.pen is missing/);
    const empty = join(root, "empty.sha256");
    await writeFile(empty, "to be set\n");
    await expect(checkArchive({ pen, record: empty })).rejects.toThrow(/must hold one line/);
    await expect(checkArchive({ pen, record: join(root, "none.sha256") })).rejects.toThrow(/none\.sha256 must hold one line/);
  });
});
