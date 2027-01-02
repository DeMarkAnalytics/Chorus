import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { exportDocuments, leftBehind, readList, releaseNotes, resultLine, serverOrigin, writeList } from "../lib/export.mjs";
import { skipWithoutOpenPencil } from "./helpers.mjs";

const repo = (path) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const run = promisify(execFile);
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const entry = (n, title, more) => ({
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

  /** A server holding `revisions`, a revision ID per document ID. Records what is downloaded from it. */
  const server = (revisions) => {
    const asked = { downloads: [] };
    const cloud = {
      getDocument: async (documentId) => {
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
  const different = async () => false;
  const clean = async (bytes) => bytes;
  const check = async () => {};
  const exportTo = async (list, { cloud, download }, { today = "2027-01-05", sameDesign = different, write = writeFile, ...rest } = {}) => {
    await writeList(listPath, list);
    const onChanged = () => writeList(listPath, list);
    return exportDocuments(cloud, list, folder, { download, clean, sameDesign, check, write, today, onChanged, ...rest });
  };

  it("writes a .fig for each listed document and records its revision and date", async () => {
    const list = { documents: [entry(1, "Kit"), entry(2, "Tasks")] };
    const results = await exportTo(list, server({ [id(1)]: id(7), [id(2)]: id(8) }));
    expect(results).toEqual([
      { title: "Kit", file: "kit.fig", outcome: "copied" },
      { title: "Tasks", file: "tasks.fig", outcome: "copied" },
    ]);
    expect(await readFile(join(folder, "tasks.fig"), "utf8")).toBe(`fig ${id(8)}`);
    expect((await readList(listPath)).documents.map((d) => [d.revisionId, d.copiedAt])).toEqual([
      [id(7), "2027-01-05"],
      [id(8), "2027-01-05"],
    ]);
    expect((await readdir(folder)).sort()).toEqual(["documents.json", "kit.fig", "tasks.fig"]);
  });

  it("skips a document whose saved version is already copied, and keeps its date", async () => {
    const list = { documents: [entry(1, "Kit"), entry(2, "Tasks")] };
    await exportTo(list, server({ [id(1)]: id(7), [id(2)]: id(8) }), { today: "2026-12-24" });
    const later = server({ [id(1)]: id(7), [id(2)]: id(9) });
    const results = await exportTo(list, later);
    expect(results.map((r) => r.outcome)).toEqual(["same version", "copied"]);
    expect(later.asked.downloads).toEqual([id(2)]);
    expect(list.documents.map((d) => d.copiedAt)).toEqual(["2026-12-24", "2027-01-05"]);
    expect(await readFile(join(folder, "tasks.fig"), "utf8")).toBe(`fig ${id(9)}`);
  });

  it("copies again when the file is gone, even at the recorded revision", async () => {
    const list = { documents: [entry(1, "Kit", { revisionId: id(7), copiedAt: "2026-12-24" })] };
    const results = await exportTo(list, server({ [id(1)]: id(7) }));
    expect(results[0].outcome).toBe("copied");
  });

  describe("a new version of a document that has a copy", () => {
    const copied = () => ({ documents: [entry(1, "Kit", { revisionId: id(7), copiedAt: "2026-12-24" })] });
    const recorded = async () => (await readList(listPath)).documents.map((d) => [d.revisionId, d.copiedAt]);
    beforeEach(() => writeFile(join(folder, "kit.fig"), "last copy"));

    it("with the same design keeps the copy and its date, and records the version, so the next export doesn't ask for it", async () => {
      const asked = [];
      const sameDesign = async (...files) => asked.push(files.map((file) => new TextDecoder().decode(file))) > 0;
      const results = await exportTo(copied(), server({ [id(1)]: id(8) }), { sameDesign });
      expect(results).toEqual([{ title: "Kit", file: "kit.fig", outcome: "same design" }]);
      expect(asked).toEqual([["last copy", `fig ${id(8)}`]]);
      expect(await readFile(join(folder, "kit.fig"), "utf8")).toBe("last copy");
      expect(await recorded()).toEqual([[id(8), "2026-12-24"]]);
      const next = server({ [id(1)]: id(8) });
      expect((await exportTo(await readList(listPath), next))[0].outcome).toBe("same version");
      expect(next.asked.downloads).toEqual([]);
    });

    it("is compared, checked and written without the server's address, and not written when the check fails", async () => {
      const asked = [];
      const seen = (name) => async (...files) => void asked.push([name, new TextDecoder().decode(files.at(-1))]);
      const clean = async (bytes) => new TextEncoder().encode(`clean ${new TextDecoder().decode(bytes)}`);
      const list = copied();
      await exportTo(list, server({ [id(1)]: id(8) }), { clean, sameDesign: seen("compared"), check: seen("checked") });
      expect(asked).toEqual([["compared", `clean fig ${id(8)}`], ["checked", `clean fig ${id(8)}`]]);
      expect(await readFile(join(folder, "kit.fig"), "utf8")).toBe(`clean fig ${id(8)}`);
      const check = async () => {
        throw new Error("the address is still in it");
      };
      const error = await exportTo(list, server({ [id(1)]: id(9) }), { check }).catch((e) => e);
      expect([error.message, error.cause.message]).toEqual(["Kit was not copied", "the address is still in it"]);
      expect(await readFile(join(folder, "kit.fig"), "utf8")).toBe(`clean fig ${id(8)}`);
      expect(await recorded()).toEqual([[id(8), "2027-01-05"]]);
    });

    it("is copied when the comparison fails, and the output says why", async () => {
      const sameDesign = async () => {
        throw new Error("the copy in the repo can't be read", { cause: new Error("not a .fig archive") });
      };
      const [result] = await exportTo(copied(), server({ [id(1)]: id(8) }), { sameDesign });
      expect(resultLine(result)).toBe(
        "Kit: wrote kit.fig, because it could not be compared with the last copy: the copy in the repo can't be read: not a .fig archive",
      );
      expect(await readFile(join(folder, "kit.fig"), "utf8")).toBe(`fig ${id(8)}`);
      expect(await recorded()).toEqual([[id(8), "2027-01-05"]]);
    });

    it("is copied without comparing after a run that stopped before recording its copy", async () => {
      const list = copied();
      const revisions = { [id(1)]: id(8) };
      const stopped = exportTo(list, server(revisions), {
        write: async (path, bytes) => {
          await writeFile(path, bytes);
          throw new Error("stopped");
        },
      });
      await expect(stopped).rejects.toThrow("Kit was not copied");
      expect(await recorded()).toEqual([[null, "2026-12-24"]]);
      const [result] = await exportTo(await readList(listPath), server(revisions), { sameDesign: async () => true });
      expect(result.outcome).toBe("copied");
      expect(await recorded()).toEqual([[id(8), "2027-01-05"]]);
    });
  });

  it("says what it did with each document", () => {
    const line = (outcome) => resultLine({ title: "Kit", file: "kit.fig", outcome });
    expect(line("copied")).toBe("Kit: wrote kit.fig");
    expect(line("same version")).toBe("Kit: unchanged, skipped");
    expect(line("same design")).toBe("Kit: saved again with the same design, skipped");
  });

  it("names the document it stopped at, and keeps what it copied before", async () => {
    const list = { documents: [entry(1, "Kit"), entry(2, "Tasks")] };
    const error = await exportTo(list, server({ [id(1)]: id(7) })).catch((e) => e);
    expect(error.message).toBe("Tasks was not copied");
    expect(error.cause.message).toBe("Document not found");
    expect((await readList(listPath)).documents.map((d) => d.revisionId)).toEqual([id(7), null]);
    expect((await readdir(folder)).sort()).toEqual(["documents.json", "kit.fig"]);
  });

  it("tells a copy that was written but not recorded from one that was not written", async () => {
    const list = { documents: [entry(1, "Kit"), entry(2, "Tasks")] };
    const revisions = { [id(1)]: id(7), [id(2)]: id(8) };
    await writeList(listPath, list);
    const progress = { written: 0, recorded: 0 };
    const onChanged = async () => {
      if (progress.recorded === 1) throw new Error("No space left");
      await writeList(listPath, list);
    };
    const { cloud, download } = server(revisions);
    const error = await exportDocuments(cloud, list, folder, { download, clean, sameDesign: different, check, write: writeFile, onChanged, progress }).catch((e) => e);
    expect(error.message).toBe("Tasks was copied to tasks.fig, but that could not be recorded");
    expect(error.cause.message).toBe("No space left");
    expect(progress).toEqual({ written: 2, recorded: 1 });
    expect(leftBehind(progress)).toBe("Copies written before this: 2. The last one could not be recorded: run the export again once the list can be written.");
    expect(leftBehind({ written: 1, recorded: 1 })).toMatch(/^Copies written before this: 1\. They are recorded/);
    expect(leftBehind({ written: 0, recorded: 0 })).toBe("No copy was changed.");
    const again = await exportTo(await readList(listPath), server(revisions), { sameDesign: async () => true });
    expect(again.map((r) => r.outcome)).toEqual(["same version", "copied"]);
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
    // The list is in a public repository, so it names no server, not even an empty one.
    await refuses({ server: "https://design.example", documents: [entry(1, "Kit")] }, /"server" does not belong in the list/);
    await refuses({ server: null, documents: [] }, /"server" does not belong in the list/);
    for (const notAList of [5, "text", true, null]) await refuses(notAList, /the list is an object with "documents"/);
    // Any other key could hold an address too. The error names the key, not what it holds.
    await refuses({ host: "design.example", documents: [] }, /: "host" does not belong in the list$/);
    await refuses({ documents: [entry(1, "Kit", { url: "design.example" })] }, /: "url" does not belong in the entry of Kit$/);
    await refuses({ documents: [entry(1, "Kit", { documentId: "kit" })] }, /Kit: "documentId"/);
    await refuses({ documents: [entry(1, "Kit", { file: "../kit.fig" })] }, /Kit: "file"/);
    await refuses({ documents: [entry(1, "Kit"), entry(1, "Tasks")] }, /listed twice/);
    await refuses({ documents: [entry(1, "Kit", { copiedAt: "yesterday" })] }, /Kit: "copiedAt"/);
  });

  it("reads a server's address as the URL parser does, and takes none with a user name or password", () => {
    expect(serverOrigin("https://design.example")).toBe("https://design.example");
    expect(serverOrigin("https://design.example:8443/documents/1?x=1#node=1:2")).toBe("https://design.example:8443");
    // What is typed and where the token would go can differ; the origin is the second.
    expect(serverOrigin("http://2130706433")).toBe("http://127.0.0.1");
    expect(serverOrigin("https://design.example\n.other.example")).toBe("https://design.example.other.example");
    const refused = ["design.example", "ftp://design.example", "https://", "", undefined, null, 5];
    for (const value of [...refused, "https://user@design.example", "https://user:pw@design.example", "https://:pw@design.example"])
      expect(serverOrigin(value), String(value)).toBeNull();
  });

  describe("the list in the repo", () => {
    it("can be read, and the README links the copy of every document in it and no other", async () => {
      const list = await readList(repo("docs/design/documents.json"));
      const readme = await readFile(repo("docs/design/README.md"), "utf8");
      const linked = new Set([...readme.matchAll(/\]\(([^)\s]+\.fig)\)/g)].map((match) => match[1]));
      expect([...linked].sort()).toEqual(list.documents.map((d) => d.file).sort());
      for (const d of list.documents) expect(readme).toContain(`| [${d.title}](${d.file}) |`);
    });

    it("has the copy of every document it records as copied, and no copy of anything else", async () => {
      const list = await readList(repo("docs/design/documents.json"));
      const copies = (await readdir(repo("docs/design"))).filter((name) => name.endsWith(".fig"));
      // A document added since the last export is listed without a copy.
      const copied = list.documents.filter((d) => d.copiedAt !== null);
      expect(copies.sort()).toEqual(copied.map((d) => d.file).sort());
    });

    it("names no server: the README gives no address of a document", async () => {
      const readme = await readFile(repo("docs/design/README.md"), "utf8");
      expect(readme).not.toMatch(/https?:\/\/[^\s<>)]+\/documents\//);
    });

    it("names no server: neither the list nor the frame map contains ://", async () => {
      for (const path of ["docs/design/documents.json", "scripts/design/frame-map.json"])
        expect(await readFile(repo(path), "utf8"), path).not.toContain("://");
    });

    it("the frame map records a document and a layer for every frame that moved, and none for an archived one", async () => {
      // The shape only. The IDs record where the move put a frame and are not updated later, so they are not held
      // against today's list of documents.
      const { frames } = JSON.parse(await readFile(repo("scripts/design/frame-map.json"), "utf8"));
      const places = new Set();
      for (const [key, frame] of Object.entries(frames)) {
        if (frame.action !== "move") {
          expect(frame, key).not.toHaveProperty("documentId");
          expect(frame, key).not.toHaveProperty("frameId");
          continue;
        }
        expect(frame.documentId, key).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
        expect(frame.frameId, key).toMatch(/^\d+:\d+$/);
        const place = `${frame.documentId}#${frame.frameId}`;
        expect(places.has(place), `${key}: ${place} is used twice`).toBe(false);
        places.add(place);
      }
      expect(places.size).toBeGreaterThan(0);
    });
  });

  describe("the command", () => {
    const started = (...args) => run(process.execPath, [repo("scripts/design/export.mjs"), "--list", listPath, ...args]);
    const command = (...args) =>
      started(...args).then(
        ({ stdout }) => ({ code: 0, output: stdout }),
        (error) => ({ code: error.code, output: error.stderr }),
      );

    it("has nothing to do before any document is listed, and needs no token for that", async () => {
      await writeList(listPath, { documents: [] });
      expect(await command()).toEqual({ code: 0, output: expect.stringContaining("lists no documents yet") });
    });

    it("prints the release notes without a server or a token", async () => {
      await writeList(listPath, { documents: [entry(1, "Kit", { copiedAt: "2026-12-24" })] });
      const { code, output } = await command("--notes");
      expect(code).toBe(0);
      expect(output).toContain("- Kit (`kit.fig`): last updated 2026-12-24");
    });

    it("asks for the server's address, and takes none from the list", async () => {
      const list = { documents: [entry(1, "Kit", { revisionId: id(7), copiedAt: "2026-12-24" })] };
      await writeList(listPath, list);
      const token = join(folder, "token");
      await writeFile(token, "s3cret", { mode: 0o600 });
      expect(await command("--token-file", token)).toEqual({ code: 1, output: "Missing --server\nNo copy was changed.\n" });
      expect(await command("--server", "https://design.example")).toEqual({ code: 1, output: "Missing --token-file\nNo copy was changed.\n" });
      const notAnAddress = await command("--server", "design.example", "--token-file", token);
      expect(notAnAddress).toEqual({ code: 1, output: expect.stringMatching(/^--server is the address of OpenPencil/) });
      const withPassword = await command("--server", "https://user:PWMARK@design.example", "--token-file", token);
      expect(withPassword).toEqual({ code: 1, output: expect.stringMatching(/^--server is the address of OpenPencil/) });
      expect(withPassword.output).not.toContain("PWMARK");
      expect(await readList(listPath)).toEqual(list);
    });

    it.skipIf(skipWithoutOpenPencil)("stops with a clear message when the server can't be reached", async () => {
      // A port that was just free, so nothing answers on it.
      const listener = createServer().listen(0, "127.0.0.1");
      await once(listener, "listening");
      const address = `http://127.0.0.1:${listener.address().port}`;
      await new Promise((done) => listener.close(done));
      const list = { documents: [entry(1, "Kit", { revisionId: id(7), copiedAt: "2026-12-24" })] };
      await writeList(listPath, list);
      const token = join(folder, "token");
      await writeFile(token, "s3cret", { mode: 0o600 });
      // Typed with more than the server's address: what is printed, and used, is where the token would go.
      const { code, stdout, stderr: output } = await started("--server", `${address}/documents/x?y=1`, "--token-file", token).catch((e) => e);
      expect(code).toBe(1);
      expect(stdout).toBe(`Copying from ${address}\n`);
      expect(output).toMatch(new RegExp(`^OpenPencil at ${address} can't be reached: .+\\nNo copy was changed\\.\\n$`));
      expect(output).not.toContain("s3cret");
      expect(await readList(listPath)).toEqual(list);
    });
  });
});
