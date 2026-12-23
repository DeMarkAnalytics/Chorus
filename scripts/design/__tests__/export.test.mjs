import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { exportDocuments, readList, releaseNotes, writeList } from "../lib/export.mjs";
import { skipWithoutOpenPencil } from "./helpers.mjs";

const repo = (path) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const run = promisify(execFile);
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const entry = (n, title, more) => ({
  area: title.toLowerCase(),
  title,
  documentId: id(n),
  file: `${title.toLowerCase()}.fig`,
  revisionId: null,
  copiedAt: null,
  ...more,
});

describe("design export", () => {
  let root;
  let folder;
  let listPath;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "design-export-"));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));
  beforeEach(async () => {
    folder = await mkdtemp(join(root, "run-"));
    listPath = join(folder, "documents.json");
  });

  /** A server holding `revisions`, a revision ID per document ID. Counts what it is asked for. */
  const server = (revisions) => {
    const asked = { documents: [], downloads: [] };
    const cloud = {
      getDocument: async (documentId) => {
        asked.documents.push(documentId);
        if (!revisions[documentId]) throw new Error("Document not found");
        return { revisionId: revisions[documentId], document: { id: documentId } };
      },
    };
    const download = async (saved) => {
      asked.downloads.push(saved.document.id);
      return new TextEncoder().encode(`fig ${saved.revisionId}`);
    };
    return { cloud, download, asked };
  };
  const exportTo = async (list, { cloud, download }, today = "2027-01-05") => {
    await writeList(listPath, list);
    return exportDocuments(cloud, list, folder, { download, today, onCopied: () => writeList(listPath, list) });
  };

  it("writes a .fig for each listed document and records its revision and date", async () => {
    const list = { server: "https://design.example", documents: [entry(1, "Kit"), entry(2, "Tasks")] };
    const results = await exportTo(list, server({ [id(1)]: id(7), [id(2)]: id(8) }));
    expect(results).toEqual([
      { title: "Kit", file: "kit.fig", copied: true },
      { title: "Tasks", file: "tasks.fig", copied: true },
    ]);
    expect(await readFile(join(folder, "tasks.fig"), "utf8")).toBe(`fig ${id(8)}`);
    expect((await readList(listPath)).documents.map((d) => [d.revisionId, d.copiedAt])).toEqual([
      [id(7), "2027-01-05"],
      [id(8), "2027-01-05"],
    ]);
    expect((await readdir(folder)).sort()).toEqual(["documents.json", "kit.fig", "tasks.fig"]);
  });

  it("skips a document whose saved version is already copied, and keeps its date", async () => {
    const list = { server: "https://design.example", documents: [entry(1, "Kit"), entry(2, "Tasks")] };
    await exportTo(list, server({ [id(1)]: id(7), [id(2)]: id(8) }), "2026-12-24");
    const later = server({ [id(1)]: id(7), [id(2)]: id(9) });
    const results = await exportTo(list, later);
    expect(results.map((r) => r.copied)).toEqual([false, true]);
    expect(later.asked.downloads).toEqual([id(2)]);
    expect(list.documents.map((d) => d.copiedAt)).toEqual(["2026-12-24", "2027-01-05"]);
    expect(await readFile(join(folder, "tasks.fig"), "utf8")).toBe(`fig ${id(9)}`);
  });

  it("copies again when the file is gone, even at the recorded revision", async () => {
    const list = { server: "https://design.example", documents: [entry(1, "Kit", { revisionId: id(7), copiedAt: "2026-12-24" })] };
    const results = await exportTo(list, server({ [id(1)]: id(7) }));
    expect(results[0].copied).toBe(true);
  });

  it("names the document it stopped at, and keeps what it copied before", async () => {
    const list = { server: "https://design.example", documents: [entry(1, "Kit"), entry(2, "Tasks")] };
    const error = await exportTo(list, server({ [id(1)]: id(7) })).catch((e) => e);
    expect(error.message).toBe("Tasks was not copied");
    expect(error.cause.message).toBe("Document not found");
    expect((await readList(listPath)).documents.map((d) => d.revisionId)).toEqual([id(7), null]);
    expect((await readdir(folder)).sort()).toEqual(["documents.json", "kit.fig"]);
  });

  it("says when each copy was last updated, for the release notes", () => {
    const list = { documents: [entry(1, "Kit", { copiedAt: "2026-12-24" }), entry(2, "Tasks")] };
    expect(releaseNotes(list, "docs/design")).toBe(
      "### Design copies\n\nBackups of the OpenPencil design documents, in `docs/design/`.\n\n" +
        "- Kit (`kit.fig`): last updated 2026-12-24\n- Tasks: no copy yet\n",
    );
  });

  it("refuses a list it can't act on", async () => {
    const refuses = async (list, message) => {
      await writeFile(listPath, JSON.stringify(list));
      await expect(readList(listPath)).rejects.toThrow(message);
    };
    const server = "https://design.example";
    await refuses({ server: null, documents: [entry(1, "Kit")] }, /"server" is missing/);
    await refuses({ server: "design.example", documents: [] }, /"server" is the address/);
    await refuses({ server, documents: [entry(1, "Kit", { documentId: "kit" })] }, /Kit: "documentId"/);
    await refuses({ server, documents: [entry(1, "Kit", { file: "../kit.fig" })] }, /Kit: "file"/);
    await refuses({ server, documents: [entry(1, "Kit"), entry(1, "Tasks")] }, /listed twice/);
    await refuses({ server, documents: [entry(1, "Kit", { copiedAt: "yesterday" })] }, /Kit: "copiedAt"/);
  });

  describe("the list in the repo", () => {
    it("can be read, and the README links every document in it and no other", async () => {
      const list = await readList(repo("docs/design/documents.json"));
      const readme = await readFile(repo("docs/design/README.md"), "utf8");
      const linked = [...readme.matchAll(/\/documents\/([0-9a-f-]{36})/g)].map((match) => match[1]).sort();
      expect(linked).toEqual(list.documents.map((d) => d.documentId).sort());
      for (const d of list.documents) expect(readme).toContain(new URL(`/documents/${d.documentId}`, list.server).href);
    });
  });

  describe("the command", () => {
    const command = (...args) =>
      run(process.execPath, [repo("scripts/design/export.mjs"), "--list", listPath, ...args]).then(
        ({ stdout }) => ({ code: 0, output: stdout }),
        (error) => ({ code: error.code, output: error.stderr }),
      );

    it("has nothing to do before any document is listed, and needs no token for that", async () => {
      await writeList(listPath, { server: null, documents: [] });
      expect(await command()).toEqual({ code: 0, output: expect.stringContaining("lists no documents yet") });
    });

    it("prints the release notes without asking the server", async () => {
      await writeList(listPath, { server: "https://design.example", documents: [entry(1, "Kit", { copiedAt: "2026-12-24" })] });
      const { code, output } = await command("--notes");
      expect(code).toBe(0);
      expect(output).toContain("- Kit (`kit.fig`): last updated 2026-12-24");
    });

    it.skipIf(skipWithoutOpenPencil)("stops with a clear message when the server can't be reached", async () => {
      // A port that was just free, so nothing answers on it.
      const listener = createServer().listen(0, "127.0.0.1");
      await once(listener, "listening");
      const address = `http://127.0.0.1:${listener.address().port}`;
      await new Promise((done) => listener.close(done));
      const list = { server: address, documents: [entry(1, "Kit", { revisionId: id(7), copiedAt: "2026-12-24" })] };
      await writeList(listPath, list);
      const token = join(folder, "token");
      await writeFile(token, "s3cret", { mode: 0o600 });
      const { code, output } = await command("--token-file", token);
      expect(code).toBe(1);
      expect(output).toContain(`OpenPencil at ${address} can't be reached: `);
      expect(output).toContain("No copy was changed.");
      expect(output).not.toContain("s3cret");
      expect(await readList(listPath)).toEqual(list);
    });
  });
});
