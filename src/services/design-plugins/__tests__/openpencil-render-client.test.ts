import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "@/lib/brand";

// Every log call, as [level, arguments].
const logged = vi.hoisted(() => [] as [string, unknown[]][]);
// When set, the memory watchdog reads this resident size (in KiB) for the renderer process.
const fakeResidentKiB = vi.hoisted(() => ({ value: 0 }));
vi.mock("@/lib/logger", () => {
  const record = (level: string) => (...args: unknown[]) => { logged.push([level, args]); };
  const log = { info: record("info"), warn: record("warn"), error: record("error"), debug: record("debug"), child: () => log };
  return { default: log };
});
// When set, the next renderer process is started by this and not by Node.
const nextSpawn = vi.hoisted(() => ({ value: undefined as (() => unknown) | undefined }));
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = (...args: unknown[]) => {
    const start = nextSpawn.value;
    nextSpawn.value = undefined;
    return start ? start() : (actual.spawn as (...args: unknown[]) => unknown)(...args);
  };
  return { ...actual, default: { ...actual, spawn }, spawn };
});
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = (path: unknown, ...rest: unknown[]) => fakeResidentKiB.value && /^\/proc\/\d+\/status$/.test(String(path))
    ? Promise.resolve(`VmRSS:\t${fakeResidentKiB.value} kB\n`)
    : (actual.readFile as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
  return { ...actual, default: { ...actual, readFile }, readFile };
});

import { renderAssets, renderSnapshot, renderSnapshotBatch } from "../openpencil/render-client";

const token = "renderer-test-secret";
const doc = { baseUrl: "https://openpencil.invalid", documentId: "5cb35c32-bfe8-4239-829e-29fc7d5340cb", token };
const target = { nodeId: "1:2", want: ["image", "tokens", "code"] as const };
const selection = { ...target, want: [...target.want] };
let temp: string;
let script: string;

const prelude = `
import { stdin, stdout } from "node:process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
const chunks = [];
for await (const chunk of stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString());
`;

async function renderer(source: string) {
  await writeFile(script, prelude + source);
}

beforeEach(async () => {
  logged.length = 0;
  fakeResidentKiB.value = 0;
  nextSpawn.value = undefined;
  temp = await mkdtemp(join(tmpdir(), "openpencil-client-test-"));
  script = join(temp, "renderer.mjs");
  vi.stubEnv("OPENPENCIL_RENDER_PATH", script);
});

afterEach(async () => {
  // No test's renderer, however it fails, gets the token into a log line.
  expect(JSON.stringify(logged)).not.toContain(token);
  vi.unstubAllEnvs();
  await rm(temp, { recursive: true, force: true });
});

const warned = (detail: object) => ["warn", [detail, "OpenPencil renderer failed"]];

describe("OpenPencil renderer process", () => {
  it("reports an absent renderer as unsupported", async () => {
    await expect(renderSnapshot(doc, selection, new AbortController().signal)).rejects.toMatchObject({ code: "unsupported" });
    expect(logged).toEqual([warned({ reason: "not_installed" })]);
  });

  it("passes the bearer token only through stdin and forwards the private CA setting", async () => {
    const marker = join(temp, "process.json");
    const certificate = join(temp, "private-ca.pem");
    vi.stubEnv("NODE_EXTRA_CA_CERTS", certificate);
    vi.stubEnv("RENDERER_TEST_TOKEN", token);
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    await renderer(`
      await writeFile(${JSON.stringify(marker)}, JSON.stringify({
        tokenInStdin: input.token === ${JSON.stringify(token)},
        tokenInArgv: JSON.stringify(process.argv).includes(input.token),
        tokenInEnvironment: JSON.stringify(process.env).includes(input.token),
        extraCa: process.env.NODE_EXTRA_CA_CERTS,
        tlsDisabled: process.env.NODE_TLS_REJECT_UNAUTHORIZED,
        heap: process.execArgv,
      }));
      console.error(input.token);
      stdout.write(JSON.stringify({ ok: false, code: "auth", message: input.token }));
    `);
    const error = await renderAssets(doc, new AbortController().signal).catch(value => value);
    expect(error).toMatchObject({ code: "auth", message: "Check the OpenPencil token and document permissions" });
    expect(String(error)).not.toContain(token);
    expect(JSON.parse(await readFile(marker, "utf8"))).toEqual({
      tokenInStdin: true, tokenInArgv: false, tokenInEnvironment: false, extraCa: certificate,
      heap: ["--max-old-space-size=1536"],
    });
  });

  it("redacts invalid output and stderr when the renderer crashes", async () => {
    await renderer('stdout.write(input.token); console.error(input.token); process.exitCode = 1;');
    await expect(renderAssets(doc, new AbortController().signal)).rejects.toMatchObject({
      code: "upstream", message: "The OpenPencil renderer failed",
    });
    expect(logged).toEqual([warned({ reason: "crashed", exitCode: 1 })]);
  });

  const stayAlive = "setInterval(() => {}, 1000);";
  it.each([
    ["a non-zero exit", "console.error(input.token); process.exit(3);", { reason: "crashed", exitCode: 3 }],
    ["a kill Chorus did not send", `process.kill(process.pid, "SIGKILL"); ${stayAlive}`, { reason: "killed", signal: "SIGKILL" }],
    ["another fatal signal", `process.kill(process.pid, "SIGTERM"); ${stayAlive}`, { reason: "crashed", signal: "SIGTERM" }],
    ["output that is not JSON", "stdout.write(input.token);", { reason: "invalid_output" }],
    ["a reply of the wrong shape", "stdout.write(JSON.stringify({ ok: true, revisionId: '90b4cc19-099b-4cc9-881f-ff277f953426', assets: [{ nodeId: input.token, title: input.token }] }));", { reason: "invalid_output" }],
    ["a failure code outside the fixed set", "stdout.write(JSON.stringify({ ok: false, code: input.token }));", { reason: "invalid_output" }],
    ["more than 4 MiB of output", `stdout.write(input.token.repeat(300_000)); ${stayAlive}`, { reason: "output_limit" }],
  ])("logs %s as a fixed reason", async (_, source, detail) => {
    await renderer(source);
    await expect(renderAssets(doc, new AbortController().signal)).rejects.toMatchObject({
      code: "upstream", message: "The OpenPencil renderer failed",
    });
    expect(logged).toEqual([warned(detail)]);
  }, 15_000);

  // Node reads the temporary directory from TMPDIR everywhere but Windows.
  it.skipIf(process.platform === "win32")("logs a workspace that could not be made", async () => {
    await renderer("stdout.write(input.token);");
    vi.stubEnv("TMPDIR", join(temp, "missing"));
    await expect(renderAssets(doc, new AbortController().signal)).rejects.toMatchObject({
      code: "upstream", message: "The OpenPencil renderer failed",
    });
    expect(logged).toEqual([warned({ reason: "workspace_failed" })]);
  });

  it("logs a renderer process that could not be started", async () => {
    await renderer("stdout.write(input.token);");
    const node = process.execPath;
    process.execPath = join(temp, "no-such-node");
    try {
      await expect(renderAssets(doc, new AbortController().signal)).rejects.toMatchObject({
        code: "upstream", message: "The OpenPencil renderer failed",
      });
    } finally {
      process.execPath = node;
    }
    expect(logged).toEqual([warned({ reason: "spawn_failed" })]);
  });

  // Node reports a missing program on the child. It throws when it is out of memory, and returns a child
  // without pipes when it is out of file descriptors.
  it.each([
    ["Node throws", () => { throw Object.assign(new Error(token), { code: "ENOMEM" }); }],
    ["Node gives no pipes", () => Object.assign(new EventEmitter(), { stdin: null, stdout: null, kill: () => false })],
  ])("logs a renderer process that could not be started when %s", async (_, start) => {
    await renderer("stdout.write(input.token);");
    nextSpawn.value = start;
    await expect(renderAssets(doc, new AbortController().signal)).rejects.toMatchObject({
      code: "upstream", message: "The OpenPencil renderer failed",
    });
    expect(logged).toEqual([warned({ reason: "spawn_failed" })]);
    // The next render starts normally, so the failed one gave its place back.
    await renderer('stdout.write(JSON.stringify({ ok: true, revisionId: "90b4cc19-099b-4cc9-881f-ff277f953426", assets: [] }));');
    await expect(renderAssets(doc, new AbortController().signal)).resolves.toEqual({ revisionId: "90b4cc19-099b-4cc9-881f-ff277f953426", assets: [] });
  });

  it.runIf(process.platform === "linux")("stops a renderer over the memory limit and logs that reason", async () => {
    fakeResidentKiB.value = 1537 * 1024;
    await renderer(`console.error(input.token); ${stayAlive}`);
    await expect(renderAssets(doc, new AbortController().signal)).rejects.toMatchObject({ code: "upstream" });
    expect(logged).toEqual([warned({ reason: "memory_limit" })]);
  }, 15_000);

  it.each([
    [{ code: "certificate" }, `${PRODUCT_NAME} does not trust the OpenPencil server's certificate`, "warn", { reason: "certificate" }],
    [{ code: "api_status", status: 502 }, "OpenPencil could not render the saved document", "warn", { reason: "api_status", status: 502 }],
    [{ code: "network" }, "OpenPencil could not render the saved document", "warn", { reason: "network" }],
    // OpenPencil chooses the storage host, so its certificate is named in the log only.
    [{ code: "storage_certificate" }, "OpenPencil could not render the saved document", "warn", { reason: "storage_certificate" }],
    [{ code: "redirect" }, "OpenPencil could not render the saved document", "warn", { reason: "redirect" }],
    // A status that is not an HTTP status is dropped, so text from the renderer never reaches the log.
    [{ code: "unknown", status: token }, "OpenPencil could not render the saved document", "warn", { reason: "unknown" }],
    [{ code: "image_unavailable" }, "OpenPencil could not draw an image of this design", "warn", { reason: "image_unavailable" }],
    [{ code: "never_saved" }, "This document has no saved version yet", "info", { reason: "never_saved" }],
  ] as const)("logs the renderer's own failure %j", async (reply, message, level, detail) => {
    await renderer(`stdout.write(JSON.stringify({ ok: false, message: input.token, ...${JSON.stringify(reply)} }));`);
    await expect(renderSnapshot(doc, selection, new AbortController().signal)).rejects.toMatchObject({ message });
    expect(logged).toEqual([[level, [detail, level === "info" ? "OpenPencil had nothing to render" : "OpenPencil render failed"]]]);
  });

  it("kills the child and removes its workspace on abort", async () => {
    const ready = join(temp, "ready.json");
    await renderer(`
      await writeFile(join(input.outDir, "partial"), "incomplete");
      await writeFile(${JSON.stringify(ready)}, JSON.stringify({ pid: process.pid, outDir: input.outDir }));
      setInterval(() => {}, 1000);
    `);
    const abort = new AbortController();
    const pending = renderSnapshot(doc, selection, abort.signal);
    try {
      await vi.waitFor(async () => expect((await stat(ready)).size).toBeGreaterThan(0), { timeout: 10_000 });
      const { pid, outDir } = JSON.parse(await readFile(ready, "utf8"));
      abort.abort();
      await expect(pending).rejects.toMatchObject({ code: "timeout" });
      expect(logged).toEqual([warned({ reason: "timeout" })]);
      expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
      await expect(stat(outDir)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      abort.abort();
      await pending.catch(() => undefined);
    }
  }, 15_000);

  it.each([1, 2])("limits concurrent children to %d and removes an aborted queued render", async limit => {
    vi.stubEnv("OPENPENCIL_RENDER_CONCURRENCY", String(limit));
    vi.resetModules();
    const { renderAssets: renderWithLimit } = await import("../openpencil/render-client");
    await renderer(`
      await writeFile(join(${JSON.stringify(temp)}, input.documentId), "started");
      setInterval(() => {}, 1000);
    `);
    const controllers = Array.from({ length: limit + 1 }, () => new AbortController());
    const pending = controllers.map((controller, i) =>
      renderWithLimit({ ...doc, documentId: String(i) }, controller.signal).catch(error => error));
    try {
      await vi.waitFor(async () => {
        for (let i = 0; i < limit; i++) await stat(join(temp, String(i)));
      }, { timeout: 10_000 });
      controllers[limit].abort();
      expect(await pending[limit]).toMatchObject({ code: "timeout" });
      await expect(stat(join(temp, String(limit)))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      controllers.forEach(controller => controller.abort());
      await Promise.all(pending);
    }
  }, 15_000);

  it.each([
    ["over the pixel limit", ["image_reduced_pixel_limit"], true],
    ["over the byte limit", ["font_substitutions", "image_reduced_byte_limit"], true],
    ["at full size with another warning", ["font_substitutions", "code_too_large"], false],
    ["at full size with no warnings", undefined, false],
  ])("marks the image of a snapshot stored %s", async (_, warnings, reduced) => {
    await renderer(`
      await writeFile(join(input.outDir, "0.png"), "image bytes");
      stdout.write(JSON.stringify({ ok: true, revisionId: input.documentId, savedAt: null, files: { image: "0.png" }, warnings: ${JSON.stringify(warnings)} }));
    `);
    const artifacts = await renderSnapshot(doc, selection, new AbortController().signal);
    expect(artifacts.image).toEqual({ mime: "image/png", bytes: Buffer.from("image bytes"), ...(reduced && { reduced: true }) });
  });

  it("marks nothing as reduced when the snapshot has no image", async () => {
    await renderer(`
      await writeFile(join(input.outDir, "tokens.json"), "{}");
      stdout.write(JSON.stringify({ ok: true, revisionId: input.documentId, savedAt: null, files: { tokens: "tokens.json" }, warnings: ["image_reduced_pixel_limit"] }));
    `);
    expect(await renderSnapshot(doc, selection, new AbortController().signal)).toEqual({
      source: { revision: doc.documentId, savedAt: null }, tokens: {},
    });
  });

  it("returns the same revision for a batch and preserves individual frame errors", async () => {
    await renderer(`
      await writeFile(join(input.outDir, "tokens.json"), '{"applied.tokens.json":{"a":1}}');
      await writeFile(join(input.outDir, "0.png"), "image bytes");
      stdout.write(JSON.stringify({
        ok: true, revisionId: input.documentId, savedAt: null,
        results: [
          { ok: true, files: { image: "0.png", tokens: "tokens.json" }, warnings: ["code_too_large", "image_reduced_pixel_limit"] },
          { ok: false, code: "frame_not_found" },
          { ok: true, files: { image: "2.png" } },
        ],
      }));
    `);
    const batch = await renderSnapshotBatch(doc, [selection, selection, selection], new AbortController().signal);
    const results = [];
    try {
      for (const index of [0, 1, 2]) results.push(await batch.read(index));
    } finally {
      await batch.dispose();
    }
    expect(results).toEqual([
      {
        ok: true, artifacts: {
          source: { revision: doc.documentId, savedAt: null },
          image: { mime: "image/png", bytes: Buffer.from("image bytes"), reduced: true },
          tokens: { "applied.tokens.json": { a: 1 } },
        },
      },
      { ok: false, code: "not_found", message: "OpenPencil frame not found in the saved document" },
      { ok: false, code: "upstream", message: "OpenPencil snapshot artifacts could not be read" },
    ]);
    expect(logged).toEqual([
      ["info", ["OpenPencil Tailwind JSX exceeded 1 MiB and was omitted"]],
      ["info", ["OpenPencil design exceeded the 8192 × 8192 pixel render limit, so its image was stored at a reduced size"]],
      ["info", [{ reason: "frame_not_found" }, "OpenPencil had nothing to render"]],
      warned({ reason: "invalid_artifacts" }),
    ]);
  });
});
