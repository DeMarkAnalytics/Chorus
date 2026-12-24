// The real client from src/lib/prisma.ts on PGlite: which failed updates count as an error in the log.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { migrationSql } from "../../services/design-plugins/__tests__/design-database-kit";
import { didUpdate } from "../conditional-update";

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/logger", () => ({ default: { ...log, child: () => log } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

let prisma: typeof import("../prisma").prisma;
let stop: (() => Promise<void>) | undefined;

beforeAll(async () => {
  const database = new PGlite();
  for (const { sql } of await migrationSql()) await database.exec(sql);
  const directory = await mkdtemp(join(tmpdir(), "chorus-conditional-update-"));
  const server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  vi.stubEnv("DATABASE_URL", `postgresql://postgres@localhost/postgres?host=${encodeURIComponent(directory)}`);
  vi.stubEnv("CHORUS_USE_PGLITE", "1");
  ({ prisma } = await import("../prisma"));
  stop = async () => {
    await prisma.$disconnect();
    await server.stop();
    await database.close();
    await rm(directory, { recursive: true, force: true });
  };
}, 60_000);
afterAll(async () => { vi.unstubAllEnvs(); await stop?.(); });
beforeEach(() => { vi.clearAllMocks(); });

type Client = Pick<typeof prisma, "company">;
const noMatch = (client: Client) => client.company.update({ where: { id: -1, name: "gone" }, data: { name: "new" }, select: { id: true } });
const logged = (level: "debug" | "error") =>
  log[level].mock.calls.filter(([message]) => String(message).includes("No record was found for an update.")).length;

it("logs a lost conditional update at debug, also in a transaction", async () => {
  expect(await didUpdate(noMatch(prisma))).toBe(false);
  expect(await prisma.$transaction((tx) => didUpdate(noMatch(tx)))).toBe(false);
  expect([logged("debug"), logged("error")]).toEqual([2, 0]);
});

it("logs any other update of a missing row as an error, also next to a conditional one", async () => {
  await expect(noMatch(prisma)).rejects.toMatchObject({ code: "P2025" });
  expect([logged("debug"), logged("error")]).toEqual([0, 1]);

  await Promise.allSettled([didUpdate(noMatch(prisma)), noMatch(prisma)]);
  expect([logged("debug"), logged("error")]).toEqual([1, 2]);
});

it("still logs a lost conditional update at debug after a development reload", async () => {
  vi.resetModules();
  const reloaded = { ...(await import("../prisma")), ...(await import("../conditional-update")) };
  expect(reloaded.didUpdate).not.toBe(didUpdate);
  expect(await reloaded.didUpdate(noMatch(reloaded.prisma))).toBe(false);
  expect([logged("debug"), logged("error")]).toEqual([1, 0]);
});

// Last, because the PGlite socket closes its connection after a failed statement.
it("passes on any other error of a conditional update, and logs it as an error", async () => {
  const [first, second] = [await prisma.company.create({ data: { name: "first" } }), await prisma.company.create({ data: { name: "second" } })];
  const taken = prisma.company.update({ where: { id: second.id }, data: { uuid: first.uuid }, select: { id: true } });
  await expect(didUpdate(taken)).rejects.toMatchObject({ code: "P2002" });
  expect(log.debug).not.toHaveBeenCalled();
  expect(log.error).toHaveBeenCalled();
});
