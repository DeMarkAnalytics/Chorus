import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const username = "team/user:@%";
const password = "example/#?%@:password%41";

describe("Prisma database connection", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("prisma", undefined);
    vi.stubGlobal("pool", undefined);
    vi.stubEnv("DATABASE_URL", undefined);
    vi.stubEnv("DB_USERNAME", username);
    vi.stubEnv("DB_PASSWORD", password);
    vi.stubEnv("DB_HOST", "db.example");
    vi.stubEnv("DB_PORT", "5434");
    vi.stubEnv("DB_NAME", "test database");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("round-trips the separate credentials and connection settings", async () => {
    const { createDedicatedDatabaseClient } = await import("../prisma");
    const client = createDedicatedDatabaseClient();
    expect(client).toMatchObject({
      user: username,
      password,
      host: "db.example",
      port: 5434,
      database: "test database",
    });
  });

  it.each([
    ["team%2D db", "team%2D db"],
    ["team%2D%zzdb", "team%2D%zzdb"],
    ["team%FF db", "team%FF db"],
    ["team%41 db", "teamA db"],
    ["team%2Ddb", "team-db"],
    ["team%2D?application_name=chorus%2", "team-"],
  ])("preserves the existing fallback database target for %s", async (name, database) => {
    vi.stubEnv("DB_USERNAME", "test-user");
    vi.stubEnv("DB_NAME", name);
    const { createDedicatedDatabaseClient } = await import("../prisma");
    const client = createDedicatedDatabaseClient();
    expect(client.database).toBe(database);
    expect(client.password).toBe(password);
  });

  it.each(["team user", "team%zz", "team%"])("preserves the fallback database target with username %s", async (name) => {
    vi.stubEnv("DB_USERNAME", name);
    vi.stubEnv("DB_NAME", "team%2Ddb");
    const { createDedicatedDatabaseClient } = await import("../prisma");
    const client = createDedicatedDatabaseClient();
    expect(client.user).toBe(name);
    expect(client.database).toBe("team%2Ddb");
  });

  it("uses DATABASE_URL when separate settings are also present", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://other-user:example%2Fpassword@other-db.example:5433/other_db");
    const { createDedicatedDatabaseClient } = await import("../prisma");
    const client = createDedicatedDatabaseClient();
    expect(client).toMatchObject({
      user: "other-user",
      password: "example/password",
      host: "other-db.example",
      port: 5433,
      database: "other_db",
    });
  });
});

describe("Prisma connection pool in a production build", () => {
  beforeEach(() => {
    vi.stubGlobal("prisma", undefined);
    vi.stubGlobal("pool", undefined);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgresql://user:password@db.example:5432/chorus");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  // The build bundles prisma.ts more than once; a module reset stands in for the second copy.
  async function poolsOfTwoCopies() {
    const on = vi.spyOn(pg.Pool.prototype, "on");
    for (let copy = 0; copy < 2; copy++) {
      vi.resetModules();
      await import("../prisma");
    }
    return [...new Set(on.mock.contexts as pg.Pool[])].map((pool) => pool.options.max);
  }

  it("shares one connection between the copies with PGlite", async () => {
    vi.stubEnv("CHORUS_USE_PGLITE", "1");
    expect(await poolsOfTwoCopies()).toEqual([1]);
  });

  it("keeps a pool for each copy with PostgreSQL", async () => {
    vi.stubEnv("CHORUS_USE_PGLITE", undefined);
    expect(await poolsOfTwoCopies()).toEqual([10, 10]);
  });
});
