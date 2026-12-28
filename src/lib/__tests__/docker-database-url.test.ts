import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import pg from "pg";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const shAvailable = spawnSync("sh", ["-c", "true"]).status === 0;
const db = {
  DB_USERNAME: "test-user",
  DB_PASSWORD: "test-password",
  DB_HOST: "db.example",
  DB_PORT: "5434",
  DB_NAME: "test_database",
};

function runEntrypoint(settings: typeof db & { DATABASE_URL?: string }) {
  const dir = mkdtempSync(join(tmpdir(), "chorus-database-url-"));
  try {
    const entrypoint = readFileSync(join(root, "docker-entrypoint.sh"), "utf8")
      .replace(". /usr/local/bin/ensure-secret.sh", '. "$TEST_SECRET_LIBRARY"');
    const outputFile = join(dir, "migration-url");
    writeFileSync(join(dir, "prisma"), '#!/bin/sh\nprintf "%s" "$DATABASE_URL" > "$TEST_MIGRATION_URL"\n', { mode: 0o755 });

    const result = spawnSync("sh", ["-c", entrypoint, "entrypoint", "true"], {
      encoding: "utf8",
      timeout: 5_000,
      env: {
        NODE_ENV: "test",
        PATH: [dir, dirname(process.execPath), process.env.PATH].join(delimiter),
        NEXTAUTH_SECRET: "test-only-nextauth-secret",
        TEST_SECRET_LIBRARY: join(root, "docker", "ensure-secret.sh"),
        TEST_MIGRATION_URL: outputFile,
        ...settings,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const logs = result.stdout + result.stderr;
    expect(logs).not.toContain(settings.DB_PASSWORD);
    expect(logs).not.toContain(encodeURIComponent(settings.DB_PASSWORD));
    return readFileSync(outputFile, "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!shAvailable)("docker-entrypoint.sh database URL", () => {
  it.each(["/", "#", "?", "%", "@", ":", "%41"])("round-trips a password containing %s", (character) => {
    const password = `example${character}password`;
    const url = new URL(runEntrypoint({ ...db, DB_PASSWORD: password }));
    expect(decodeURIComponent(url.username)).toBe(db.DB_USERNAME);
    expect(decodeURIComponent(url.password)).toBe(password);
    expect(url.hostname).toBe(db.DB_HOST);
    expect(url.port).toBe(db.DB_PORT);
    expect(url.pathname).toBe(`/${db.DB_NAME}`);
  });

  it("round-trips a username with reserved characters", () => {
    const username = "team/user:@%";
    const url = new URL(runEntrypoint({ ...db, DB_USERNAME: username }));
    expect(decodeURIComponent(url.username)).toBe(username);
    expect(decodeURIComponent(url.password)).toBe(db.DB_PASSWORD);
  });

  it.each(["test database", "test%zzdatabase"])("preserves credentials with database name %s", (database) => {
    const password = "example/password";
    const connectionString = runEntrypoint({ ...db, DB_PASSWORD: password, DB_NAME: database });
    const client = new pg.Client({ connectionString });
    expect(client.database).toBe(database);
    expect(client.password).toBe(password);
  });

  it("passes through an explicit URL unchanged", () => {
    const url = "postgresql://user:example%2fpassword@other-db:5433/other?sslmode=require";
    expect(runEntrypoint({ ...db, DATABASE_URL: url })).toBe(url);
  });
});
