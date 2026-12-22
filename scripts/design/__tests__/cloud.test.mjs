import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { skipWithoutOpenPencil } from "./helpers.mjs";

const kit = { title: "Kit", kit: true };
const area = { title: "Tasks", kit: false };

describe.skipIf(skipWithoutOpenPencil)("upload", () => {
  let cloud;
  let root;
  beforeAll(async () => {
    cloud = await import("../lib/cloud.mjs");
    root = await mkdtemp(join(tmpdir(), "design-token-"));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  const plan = (documents, libraries, options) =>
    cloud.planUpload(
      { listDocuments: async () => documents, listWorkspaceLibraries: async () => libraries },
      "workspace",
      [kit, area],
      { replace: false, revisionId: "new", previousRevisionId: null, ...options },
    );
  const saved = [
    { id: "k", name: "Kit", currentRevisionId: "r1" },
    { id: "t", name: "Tasks", currentRevisionId: "r2" },
  ];
  const library = { libraryId: "chorus-ui-kit", documentId: "k", revisionId: "old" };

  it("plans new documents in an empty workspace", async () => {
    const { plan: documents, published } = await plan([], []);
    expect(documents.map((d) => d.existing)).toEqual([undefined, undefined]);
    expect(published).toBe(false);
  });

  it("refuses to save over documents unless told to", async () => {
    await expect(plan(saved, [])).rejects.toThrow(/already have a saved version[\s\S]*Kit[\s\S]*Tasks/);
    await expect(plan(saved, [], { replace: true })).resolves.toMatchObject({ published: false });
  });

  it("refuses a kit that does not follow the published one", async () => {
    await expect(plan(saved, [library], { replace: true })).rejects.toThrow(/--previous-revision old/);
    await expect(plan(saved, [library], { replace: true, previousRevisionId: "old" })).resolves.toBeTruthy();
  });

  it("does not publish the same kit twice", async () => {
    const { published } = await plan(saved, [{ ...library, revisionId: "new" }], { replace: true });
    expect(published).toBe(true);
  });

  it("refuses when the kit belongs to another document, or a name is used twice", async () => {
    await expect(plan(saved, [{ ...library, documentId: "x", revisionId: "new" }], { replace: true })).rejects.toThrow(
      /belongs to document x/,
    );
    await expect(plan([...saved, { id: "t2", name: "Tasks" }], [])).rejects.toThrow(/2 documents named Tasks/);
  });

  it("reads a token only from a private file, and never repeats it", async () => {
    const path = join(root, "token");
    await writeFile(path, "s3cret\n");
    await chmod(path, 0o644);
    const error = await cloud.readToken(path).catch((e) => e);
    expect(error.message).toMatch(/can be read by other users/);
    expect(error.message).not.toContain("s3cret");
    await chmod(path, 0o600);
    await expect(cloud.readToken(path)).resolves.toBe("s3cret");
  });
});
