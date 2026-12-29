import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const library = resolve(__dirname, "../../../docker/drop-root.sh");
const shAvailable = spawnSync("sh", ["-c", "true"]).status === 0;

function start(settings: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "chorus-drop-root-"));
  try {
    mkdirSync(join(dir, "data"));
    if (settings.TEST_UNREADABLE_PGLITE) mkdirSync(join(dir, "data", "pglite"));
    const entrypoint = join(dir, "entrypoint");
    const scripts = {
      id: 'echo "$TEST_UID"',
      "su-exec": `
        [ "$1" = node ] || exit 99
        shift
        case "$1" in
          true) [ -z "$TEST_FAIL_SWITCH" ] ;;
          sh) [ -z "$TEST_FAIL_DATA" ] && { [ -z "$TEST_UNREADABLE_SECRET" ] || [ "$6" = no ]; } ;;
          find) [ -z "$TEST_UNREADABLE_PGLITE" ] ;;
          test) exit 1 ;;
          *) TEST_UID=1000 exec "$@" ;;
        esac`,
      chown: 'test "$1:$2" = "-h:node:node" && echo chown',
      mktemp: '[ -z "$TEST_FAIL_ROOT_WRITE" ] && exec "$TEST_MKTEMP" "$@"',
      entrypoint: `
        set -e
        . "$TEST_SECRET_LIBRARY"
        . "$TEST_LIBRARY"
        drop_root "$@"
        printf 'started as %s with <%s> <%s>\\n' "$(id -u)" "$1" "$2"`,
    };
    for (const [name, body] of Object.entries(scripts)) {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    // Keep the test independent of the host's numeric users and find flavor.
    writeFileSync(join(dir, "find"), `#!/bin/sh
[ "$1" = "$CHORUS_DATA_DIR" ] || exit 1
shift
[ "$1 $2 $3 $4 $5 $6 $7 $8 $9" = "( ! -user node -o ! -group node )" ] || exit 1
shift 9
[ "$*" = "-exec chown -h node:node {} +" ] &&
exec chown -h node:node "$CHORUS_DATA_DIR"
`, { mode: 0o755 });
    const result = spawnSync(entrypoint, ["two words", "a * b"], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: [dir, process.env.PATH].join(delimiter),
        TEST_MKTEMP: spawnSync("sh", ["-c", "command -v mktemp"], { encoding: "utf8" }).stdout.trim(),
        TEST_LIBRARY: library,
        TEST_SECRET_LIBRARY: resolve(__dirname, "../../../docker/ensure-secret.sh"),
        TEST_UID: "0",
        CHORUS_DATA_DIR: join(dir, "data"),
        ...settings,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!shAvailable)("Docker entrypoint privilege drop", () => {
  it("leaves an explicit non-root user alone", () => {
    const { stdout, stderr } = start({ TEST_UID: "12345" });
    expect(stdout).toBe("started as 12345 with <two words> <a * b>\n");
    expect(stderr).toBe("");
  });

  it("hands over the data and preserves argument boundaries on re-exec", () => {
    const { stdout, stderr } = start();
    expect(stdout).toBe("chown\nstarted as 1000 with <two words> <a * b>\n");
    expect(stderr).toBe("");
  });

  it("leaves ownership alone when the initial switch fails", () => {
    const { stdout, stderr } = start({ TEST_FAIL_SWITCH: "1" });
    expect(stdout).toBe("started as 0 with <two words> <a * b>\n");
    expect(stderr).toContain("requires SETUID and SETGID");
  });

  it("warns and continues as root if node cannot use the data", () => {
    const { stdout, stderr } = start({ TEST_FAIL_DATA: "1" });
    expect(stdout).toContain("started as 0");
    expect(stderr).toContain("/app/data could not be handed over");
    expect(stderr).toContain("docs/DOCKER.md#the-user-chorus-runs-as");
    expect(stderr).not.toContain("root cannot use /app/data either");
  });

  it("names the fix if root also cannot use the data", () => {
    const { stderr } = start({ TEST_FAIL_DATA: "1", TEST_FAIL_ROOT_WRITE: "1" });
    expect(stderr).toContain("root cannot use /app/data either");
    expect(stderr).toContain("Start the container as user 1000:1000");
  });

  it("ignores an unreadable persisted file when an explicit secret wins", () => {
    const { stdout, stderr } = start({
      NEXTAUTH_SECRET: "test-only-explicit-secret",
      TEST_UNREADABLE_SECRET: "1",
    });
    expect(stdout).toContain("started as 1000");
    expect(stderr).toBe("");
  });

  it("still checks the persisted file for an explicit placeholder", () => {
    const { stdout, stderr } = start({
      NEXTAUTH_SECRET: "chorus-local-secret",
      TEST_UNREADABLE_SECRET: "1",
    });
    expect(stdout).toContain("started as 0");
    expect(stderr).toContain("/app/data could not be handed over");
  });

  it.each(["DATABASE_URL", "DB_HOST"])("ignores inactive PGlite data with %s", (setting) => {
    const { stdout, stderr } = start({
      [setting]: "external-database",
      TEST_UNREADABLE_PGLITE: "1",
    });
    expect(stdout).toContain("started as 1000");
    expect(stderr).toBe("");
  });

  it("ignores an unusable data mount when both startup dependencies are external", () => {
    const { stdout, stderr } = start({
      DATABASE_URL: "test-only-external-url",
      NEXTAUTH_SECRET: "test-only-explicit-secret",
      TEST_FAIL_DATA: "1",
    });
    expect(stdout).toContain("started as 1000");
    expect(stderr).toBe("");
  });

  it("still checks active PGlite data", () => {
    const { stdout, stderr } = start({ TEST_UNREADABLE_PGLITE: "1" });
    expect(stdout).toContain("started as 0");
    expect(stderr).toContain("/app/data could not be handed over");
  });

  it("warns about an unreadable certificate and still switches", () => {
    const { stdout, stderr } = start({ NODE_EXTRA_CA_CERTS: "/test/ca.pem" });
    expect(stdout).toContain("started as 1000");
    expect(stderr).toContain("user 1000 cannot read NODE_EXTRA_CA_CERTS (/test/ca.pem)");
  });
});
