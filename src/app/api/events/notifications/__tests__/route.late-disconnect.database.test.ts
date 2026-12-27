// The daemon's event stream with the real services and Prisma engine on PGlite: which stream's end may end the runs.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { ExecutionEvent } from "@/services/daemon-execution.service";
import type { AgentAuthContext } from "@/types/auth";
import type { PrismaClient } from "../../../../../generated/prisma/client";
import { createWorld, startDatabase, type World } from "../../../../../services/design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: state.auth }));

describe("the end of a daemon's event stream", { timeout: 20_000 }, () => {
  let db: PrismaClient;
  let stop: () => Promise<void>;
  let route: typeof import("../route");
  let executions: typeof import("@/services/daemon-execution.service");
  let bus: typeof import("@/lib/event-bus");
  let w: World;
  let agent: AgentAuthContext;

  beforeAll(async () => {
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    ({ db, stop } = await startDatabase());
    state.db = db;
    [route, executions, bus] = await Promise.all([import("../route"), import("@/services/daemon-execution.service"), import("@/lib/event-bus")]);
  }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await stop?.(); }, 60_000);
  beforeEach(async () => {
    w = await createWorld(db);
    agent = await w.newAgent("Worker", ["developer_agent"]);
    state.auth.mockReset().mockResolvedValue(agent);
  });

  // A daemon process reports when it started. A reconnect reports the same time, a restarted daemon a later one.
  const STARTED = "2026-12-27T03:00:00.000Z";
  const RESTARTED = "2026-12-27T04:00:00.000Z";

  /** Opens the stream as the daemon does. `close` ends it and gives what the cleanup then sent to open pages. */
  const open = async (startedAt = STARTED) => {
    const abort = new AbortController();
    const daemon = new URLSearchParams({ clientType: "claude_code", host: "box", cwd: "/repo", startedAt });
    const response = await route.GET(new NextRequest(new URL(`http://localhost/api/events/notifications?${daemon}`), { signal: abort.signal }));
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("connection_registered")) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`The stream closed before it registered: ${text}`);
      text += decoder.decode(value, { stream: true });
    }
    const { connectionUuid } = JSON.parse(/data: (.*connection_registered.*)\n/.exec(text)![1]) as { connectionUuid: string };
    const close = () => {
      const published = new Promise<ExecutionEvent>((resolve) => bus.eventBus.once(executions.executionEventName(connectionUuid), resolve));
      abort.abort();
      return published;
    };
    return { connectionUuid, close };
  };
  const newTask = async () => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", status: "in_progress", createdByUuid: w.person.actorUuid,
  } })).uuid;
  const runs = (connectionUuid: string) => db.daemonExecution.findMany({ where: { connectionUuid }, orderBy: { id: "asc" } });
  const connection = (uuid: string) => db.daemonConnection.findUniqueOrThrow({ where: { uuid } });

  it("leaves the runs alone when the daemon has reconnected, and ends them when the current stream ends", async () => {
    const old = await open();
    const { connectionUuid } = old;
    const { connectedAt } = await connection(connectionUuid);
    await executions.reconcileSnapshot(w.companyUuid, agent.actorUuid, connectionUuid, [
      { entityType: "task", entityUuid: await newTask(), status: "running", startedAt: new Date() },
      { entityType: "task", entityUuid: await newTask(), status: "queued" },
    ]);

    // The daemon's side of the stream dropped and it reconnected; the server has not noticed yet.
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(connectedAt.getTime()));
    const current = await open();
    expect(current.connectionUuid).toBe(connectionUuid);
    expect((await connection(connectionUuid)).connectedAt.getTime()).toBeGreaterThan(connectedAt.getTime());

    // Now the server notices that the old stream is gone.
    const afterOld = await old.close();
    expect(await runs(connectionUuid)).toMatchObject([{ status: "running", streamLostAt: null }, { status: "queued", streamLostAt: null }]);
    expect(afterOld.executions.map((run) => run.status)).toEqual(["running", "queued"]);
    expect(await connection(connectionUuid)).toMatchObject({ status: "online", disconnectedAt: null });

    // The end of the current stream is a normal disconnect.
    const afterCurrent = await current.close();
    expect(await runs(connectionUuid)).toMatchObject([
      { status: "ended", streamLostAt: expect.any(Date) }, { status: "ended", streamLostAt: expect.any(Date) },
    ]);
    expect(afterCurrent.executions).toEqual([]);
    await vi.waitFor(async () => expect(await connection(connectionUuid)).toMatchObject({ status: "offline", disconnectedAt: expect.any(Date) }));
  });

  it("ends the runs of a daemon process when a new process takes over its connection", async () => {
    const old = await open();
    const { connectionUuid } = old;
    const run = async (status: "running" | "queued") => ({ entityType: "task" as const, entityUuid: await newTask(), status });
    await executions.reconcileSnapshot(w.companyUuid, agent.actorUuid, connectionUuid, [await run("running"), await run("queued")]);

    // The process died without a word. The server still holds its stream when the restarted daemon registers.
    await db.daemonConnection.update({ where: { uuid: connectionUuid }, data: { lastSeenAt: new Date(Date.now() - 120_000) } });
    const published = new Promise<ExecutionEvent>((resolve) => bus.eventBus.once(executions.executionEventName(connectionUuid), resolve));
    const current = await open(RESTARTED);
    expect(current.connectionUuid).toBe(connectionUuid);
    const ended = [{ status: "ended", streamLostAt: null }, { status: "ended", streamLostAt: null }];
    expect(await runs(connectionUuid)).toMatchObject(ended);
    expect((await published).executions).toEqual([]);

    // The new process starts a run of its own. Then the server notices that the old stream is gone.
    await executions.reconcileSnapshot(w.companyUuid, agent.actorUuid, connectionUuid, [await run("running")]);
    const afterOld = await old.close();
    expect(await runs(connectionUuid)).toMatchObject([...ended, { status: "running", streamLostAt: null }]);
    expect(afterOld.executions.map((item) => item.status)).toEqual(["running"]);
    await current.close();
  });
});
