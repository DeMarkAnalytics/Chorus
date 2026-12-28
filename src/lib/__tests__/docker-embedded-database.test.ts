import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const shAvailable = spawnSync("sh", ["-c", "true"]).status === 0;

/** Runs the real entrypoint with stand-ins for node and prisma, and returns what the app process gets. */
function appEnvironment(settings: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "chorus-embedded-database-"));
  try {
    const entrypoint = readFileSync(join(root, "docker-entrypoint.sh"), "utf8")
      .replace(". /usr/local/bin/ensure-secret.sh", '. "$TEST_SECRET_LIBRARY"')
      .replace("/app/data/pglite", join(dir, "pglite"));
    for (const name of ["node", "prisma"]) writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    const app = 'printf "%s\\n" "url=$DATABASE_URL" "embedded=${CHORUS_USE_PGLITE-unset}"';
    const result = spawnSync("sh", ["-c", entrypoint, "entrypoint", "sh", "-c", app], {
      encoding: "utf8",
      timeout: 5_000,
      env: {
        NODE_ENV: "test",
        PATH: [dir, process.env.PATH].join(delimiter),
        NEXTAUTH_SECRET: "test-only-nextauth-secret",
        TEST_SECRET_LIBRARY: join(root, "docker", "ensure-secret.sh"),
        ...settings,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.split("\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!shAvailable)("docker-entrypoint.sh embedded database", () => {
  it.each<Record<string, string>>([{}, { CHORUS_USE_PGLITE: "0" }])("limits the app's pool to one connection (%o)", (settings) => {
    const lines = appEnvironment(settings);
    expect(lines).toContain("url=postgresql://postgres:postgres@localhost:5433/postgres?sslmode=disable");
    expect(lines).toContain("embedded=1");
  });

  it("leaves an external database at the normal pool size", () => {
    const url = "postgresql://user:password@db.example:5432/chorus";
    const lines = appEnvironment({ DATABASE_URL: url });
    expect(lines).toContain(`url=${url}`);
    expect(lines).toContain("embedded=unset");
  });
});
