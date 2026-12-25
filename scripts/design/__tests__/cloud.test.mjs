import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { reasons } from "../lib/report.mjs";
import { skipWithoutOpenPencil } from "./helpers.mjs";

const kit = { title: "Kit", kit: true };
const area = { title: "Tasks", kit: false };
/** What a 0.19.0-beta.2 server answers, without its address. */
const discovery = {"protocolVersion": "1", "deployment": "self-hosted", "authURL": "http://127.0.0.1:8788/api/auth", "localEditor": true, "authentication": {"emailPassword": {"signIn": true, "signUp": true, "listed": true, "minimumPasswordLength": 8}, "socialProviders": [], "enterpriseSSO": false, "enrollmentMode": "open", "mfa": {"deploymentAdminRequired": false, "totp": true, "passkeys": true, "recoveryCodes": true}}, "capabilities": {"documents": true, "workspaces": true, "collaboration": true, "embedding": false, "apps": false, "agents": false}};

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
    await writeFile(path, "s3cret\nmy token");
    const twoLines = await cloud.readToken(path).catch((e) => e);
    expect(twoLines.message).toMatch(/only the token, on one line/);
    expect(twoLines.message).not.toContain("s3cret");
  });

  describe("connect", () => {
    afterEach(() => vi.unstubAllGlobals());
    const connectTo = async (apiURL) => {
      const path = join(root, "connect-token");
      await writeFile(path, "s3cret", { mode: 0o600 });
      vi.stubGlobal("fetch", async () => Response.json({ ...discovery, apiURL }));
      return cloud.connect("https://design.example", path);
    };

    it("tells a server that can't be reached from one that is not OpenPencil", async () => {
      const path = join(root, "reach-token");
      await writeFile(path, "s3cret", { mode: 0o600 });
      const failing = async (answer) => {
        vi.stubGlobal("fetch", answer);
        return cloud.connect("https://design.example", path).catch((e) => e);
      };
      const rejects = (message, more) => async () => {
        throw new TypeError("fetch failed", { cause: Object.assign(new Error(message), more) });
      };
      const down = await failing(rejects("connect ECONNREFUSED", { code: "ECONNREFUSED" }));
      expect(down.message).toBe("OpenPencil at https://design.example can't be reached");
      expect(down.cause.cause.cause.message).toBe("connect ECONNREFUSED");
      const other = await failing(async () => new Response("Not Found", { status: 404 }));
      expect(other.message).toBe("OpenPencil at https://design.example can't be used");
    });

    it("says a server can't be reached only when waiting could help", async () => {
      const path = join(root, "down-token");
      await writeFile(path, "s3cret", { mode: 0o600 });
      const problem = async (answer) => {
        vi.stubGlobal("fetch", answer);
        const error = await cloud.connect("https://design.example", path).catch((e) => e);
        return error.message.replace("OpenPencil at https://design.example ", "");
      };
      const rejects = (cause) => async () => {
        throw new TypeError("fetch failed", { cause });
      };
      const coded = (message, code) => Object.assign(new Error(message), { code });
      expect(await problem(rejects(coded("other side closed", "UND_ERR_SOCKET")))).toBe("can't be reached");
      expect(await problem(rejects(coded("getaddrinfo EAI_AGAIN design.example", "EAI_AGAIN")))).toBe("can't be reached");
      expect(
        await problem(async () => {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }),
      ).toBe("can't be reached");
      expect(await problem(async () => new Response("Bad Gateway", { status: 502 }))).toBe("can't be reached");
      // Neither of these gets better by waiting, so the release may not skip the export for them.
      expect(await problem(rejects(coded("self-signed certificate", "DEPTH_ZERO_SELF_SIGNED_CERT")))).toBe("can't be used");
      expect(await problem(rejects(coded("getaddrinfo ENOTFOUND design.example", "ENOTFOUND")))).toBe("can't be used");
      expect(await problem(rejects(new Error("unknown")))).toBe("can't be used");
    });

    it("reads every address a connection was tried on", async () => {
      const path = join(root, "addresses-token");
      await writeFile(path, "s3cret", { mode: 0o600 });
      const tried = [
        Object.assign(new Error("connect EINVAL fe80::1:443"), { code: "EINVAL" }),
        Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" }),
      ];
      vi.stubGlobal("fetch", async () => {
        // As Node reports it: no message of its own, and the code of the first address only.
        throw new TypeError("fetch failed", { cause: Object.assign(new AggregateError(tried, ""), { code: "EINVAL" }) });
      });
      const error = await cloud.connect("https://design.example", path).catch((e) => e);
      expect(error.message).toBe("OpenPencil at https://design.example can't be reached");
      expect(reasons(error)).toMatch(/fetch failed: connect EINVAL fe80::1:443: connect ECONNREFUSED 127\.0\.0\.1:443$/);
      // Some other library's error, with `errors` that is not a list.
      expect(reasons(Object.assign(new Error("Refused"), { errors: { name: "is required" } }))).toBe("Refused");
    });

    it("sends the token in the clear only to this machine", async () => {
      const path = join(root, "clear-token");
      await writeFile(path, "s3cret", { mode: 0o600 });
      const requests = [];
      const connectOver = (server) => {
        vi.stubGlobal("fetch", async (input, init) => {
          requests.push(new Request(input, init));
          return Response.json({ ...discovery, apiURL: `${server}/api` });
        });
        return cloud.connect(server, path);
      };
      await expect(connectOver("http://design.example")).rejects.toThrow(/access token only over HTTPS/);
      await expect(connectOver("http://127.0.0.1:8787")).resolves.toBeDefined();
      expect(requests).toHaveLength(2);
      expect(requests.filter((request) => request.headers.has("authorization"))).toEqual([]);
    });

    it("refuses a server that names another host, which would get the token", async () => {
      await expect(connectTo("https://other.example/api")).rejects.toThrow(/API is at https:\/\/other\.example/);
      await expect(connectTo("https://design.example/api")).resolves.toBeDefined();
    });
  });
});
