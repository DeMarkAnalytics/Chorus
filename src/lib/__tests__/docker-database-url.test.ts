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

/** Runs the real entrypoint and returns the URL the migration gets and the PGlite flag the app gets. */
function launch(settings: Record<string, string>, { fakeNode = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "chorus-database-url-"));
  try {
    const entrypoint = readFileSync(join(root, "docker-entrypoint.sh"), "utf8")
      .replace(". /usr/local/bin/drop-root.sh", '. "$TEST_DROP_ROOT_LIBRARY"')
      .replace(". /usr/local/bin/ensure-secret.sh", '. "$TEST_SECRET_LIBRARY"')
      .replace("/app/data/pglite", join(dir, "pglite"));
    const outputFile = join(dir, "migration-url");
    writeFileSync(join(dir, "prisma"), '#!/bin/sh\nprintf "%s" "$DATABASE_URL" > "$TEST_MIGRATION_URL"\n', { mode: 0o755 });
    writeFileSync(join(dir, "id"), "#!/bin/sh\necho 1000\n", { mode: 0o755 });
    if (fakeNode) writeFileSync(join(dir, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    const result = spawnSync("sh", ["-c", entrypoint, "entrypoint", "sh", "-c", 'echo "app flag: ${CHORUS_USE_PGLITE-unset}"'], {
      encoding: "utf8",
      timeout: 5_000,
      env: {
        NODE_ENV: "test",
        PATH: [dir, dirname(process.execPath), process.env.PATH].join(delimiter),
        NEXTAUTH_SECRET: "test-only-nextauth-secret",
        TEST_DROP_ROOT_LIBRARY: join(root, "docker", "drop-root.sh"),
        TEST_SECRET_LIBRARY: join(root, "docker", "ensure-secret.sh"),
        TEST_MIGRATION_URL: outputFile,
        ...settings,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return {
      url: readFileSync(outputFile, "utf8"),
      flag: /^app flag: (.*)$/m.exec(result.stdout)?.[1],
      logs: result.stdout + result.stderr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runEntrypoint(settings: typeof db & { DATABASE_URL?: string }) {
  const { url, logs } = launch(settings);
  expect(logs).not.toContain(settings.DB_PASSWORD);
  expect(logs).not.toContain(encodeURIComponent(settings.DB_PASSWORD));
  return url;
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

describe.skipIf(!shAvailable)("docker-entrypoint.sh embedded database", () => {
  it.each<Record<string, string>>([{}, { CHORUS_USE_PGLITE: "0" }])("sets the PGlite flag for the app (%o)", (settings) => {
    const { url, flag } = launch(settings, { fakeNode: true });
    expect(url).toBe("postgresql://postgres:postgres@localhost:5433/postgres?sslmode=disable");
    expect(flag).toBe("1");
  });

  it("leaves the flag unset with an external database", () => {
    expect(launch(db).flag).toBe("unset");
  });
});
