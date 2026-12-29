import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildDaemon } from "../daemon.mjs";
import { Waker } from "../waker.mjs";

const silent = { info() {}, warn() {}, error() {} };
const creds = { url: "http://chorus.test", apiKey: "cho_test" };

describe("directed runtime cwd isolation", () => {
  it("creates one isolated Waker context per runtime cwd without adding connections", () => {
    const daemon = buildDaemon(creds, {
      cwd: "/startup",
      browseRoots: ["/work"],
      logger: silent,
      mcpClient: {},
      lineage: { resolve: vi.fn() },
      spawner: {},
      sseListener: {},
    });
    const connection = daemon.connections[0];

    connection.waker.markQueued(
      { entityType: "task", entityUuid: "task-a", runtimeCwd: "/work/a" },
      "idea:a",
      {},
    );
    connection.waker.markQueued(
      { entityType: "task", entityUuid: "task-b", runtimeCwd: "/work/b" },
      "idea:b",
      {},
    );

    expect(connection.runtimeWakers.size).toBe(3);
    expect(daemon.connections).toHaveLength(1);
    expect(connection.runtimeWakers.get("/work/a")).not.toBe(
      connection.runtimeWakers.get("/work/b"),
    );
  });

  it.each([
    { spelling: "canonical", useStartupLink: false },
    { spelling: "with a symlink and parent segment", useStartupLink: true },
  ])("runs directed wakes in a served folder $spelling and keeps the browse-root boundary", async ({ useStartupLink }) => {
    const fixture = await mkdtemp(join(tmpdir(), "chorus-runtime-cwd-"));
    try {
      const base = await realpath(fixture);
      const served = join(base, "served");
      const browse = join(base, "browse");
      const unserved = join(base, "unserved");
      const child = join(served, "child");
      const workspace = join(browse, "workspace");
      await Promise.all([child, workspace, unserved].map((cwd) => mkdir(cwd, { recursive: true })));
      const link = join(browse, "link");
      const servedLink = join(served, "link");
      const unservedChild = join(unserved, "child");
      await mkdir(unservedChild);
      await Promise.all([symlink(unserved, link, "junction"), symlink(unservedChild, servedLink, "junction")]);

      const startupLink = join(unserved, "startup");
      if (useStartupLink) await symlink(child, startupLink, "junction");
      const configuredCwd = useStartupLink ? `${startupLink}${sep}..` : served;
      const spawn = vi.fn(async () => ({ exitCode: 0, isNew: true }));
      const advanceTurn = vi.fn(async () => ({ ok: true, data: { turnUuid: "cwd-turn" } }));
      const daemon = buildDaemon(creds, {
        cwd: configuredCwd,
        browseRoots: [browse],
        logger: silent,
        mcpClient: {},
        lineage: { resolve: async () => ({ rootIdeaUuid: null, directIdeaUuid: null }) },
        hooks: {},
        spawner: { wake: spawn, wakeErrorSource: "claude" },
        advanceTurn,
        sseListener: {},
      });
      const entityUuid = "11111111-1111-4111-8111-111111111111";
      const reviewSession = `review:proposal:${entityUuid}`;
      const review = { action: "mentioned", entityType: "proposal", entityUuid, sessionId: reviewSession };
      await daemon.waker.wake({ ...review, runtimeCwd: configuredCwd }, `session:${reviewSession}`, {});
      expect(spawn).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: served }));

      const task = { action: "task_assigned", entityType: "task", entityUuid };
      await daemon.waker.wake({ ...task, runtimeCwd: workspace }, `entity:task:${entityUuid}`, {});
      expect(spawn).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: workspace }));

      for (const runtimeCwd of [
        unserved, child, `${served}${sep}..${sep}unserved`, link, `${servedLink}${sep}..`,
      ]) {
        spawn.mockClear();
        await daemon.waker.wake({ ...task, runtimeCwd }, `entity:task:${entityUuid}`, {});
        expect(spawn).not.toHaveBeenCalled();
        expect(advanceTurn).toHaveBeenLastCalledWith(expect.objectContaining({
          status: "interrupted",
          interruptedReason: "invalid_path",
          wakeError: expect.objectContaining({ message: "OUTSIDE_ROOT" }),
        }));
      }
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it("revalidates immediately before probe and spawn and uses the normalized cwd for both", async () => {
    const calls = [];
    const waker = new Waker({
      creds,
      cwd: "/startup",
      logger: silent,
      lineage: { resolve: async () => ({ rootIdeaUuid: null, directIdeaUuid: null }) },
      validateRuntimeCwd: async (cwd) => {
        calls.push(["validate", cwd]);
        return { normalizedPath: "/work/normalized" };
      },
      isNewSessionFn: (sessionId, cwd) => {
        calls.push(["probe", cwd]);
        return true;
      },
      writeMcpConfigFn: () => ({ path: "/tmp/mcp.json", cleanup() {} }),
      spawner: {
        wake: async ({ cwd }) => {
          calls.push(["spawn", cwd]);
          return { sessionId: "11111111-1111-4111-8111-111111111111", exitCode: 0, isNew: true };
        },
      },
    });

    await waker.wake(
      {
        action: "task_assigned",
        entityType: "task",
        entityUuid: "11111111-1111-4111-8111-111111111111",
        runtimeCwd: "/work/raw",
      },
      "entity:task:11111111-1111-4111-8111-111111111111",
      {},
    );

    expect(calls.slice(0, 3)).toEqual([
      ["validate", "/work/raw"],
      ["probe", "/work/normalized"],
      ["spawn", "/work/normalized"],
    ]);
  });

  it("reports an invalid directed cwd as an explicit terminal turn state", async () => {
    const advanceTurn = vi.fn(async () => ({ ok: true, data: { turnUuid: "cwd-turn" } }));
    const error = Object.assign(new Error("outside configured roots"), {
      code: "OUTSIDE_ROOT",
    });
    const waker = new Waker({
      creds,
      cwd: "/startup",
      logger: silent,
      lineage: { resolve: async () => ({ rootIdeaUuid: null, directIdeaUuid: null }) },
      validateRuntimeCwd: async () => {
        throw error;
      },
      advanceTurn,
      spawner: { wake: vi.fn(), wakeErrorSource: "claude" },
    });

    await waker.wake(
      {
        action: "task_assigned",
        entityType: "task",
        entityUuid: "11111111-1111-4111-8111-111111111111",
        runtimeCwd: "/outside",
      },
      "entity:task:11111111-1111-4111-8111-111111111111",
      {},
    );

    expect(advanceTurn).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ status: "running" }),
    );
    expect(advanceTurn).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        status: "interrupted",
        interruptedReason: "invalid_path",
        turnUuid: "cwd-turn",
        wakeError: expect.objectContaining({ kind: "startup", source: "claude", message: "outside configured roots" }),
      }),
    );
    expect(advanceTurn.mock.lastCall[0]).not.toHaveProperty("transcriptRelayError");
  });
});
