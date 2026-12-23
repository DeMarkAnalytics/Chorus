import { spawn } from "node:child_process";
import { open, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve as absolutePath } from "node:path";
import { z } from "zod";
import logger from "@/lib/logger";
import { DesignProviderError, type DesignFailure, type DesignProviderErrorCode, type DesignResult, type SnapshotArtifacts } from "../provider";

const log = logger.child({ module: "openpencil-render" });
const MiB = 1024 * 1024;
const memoryMiB = 1536;
const maxConcurrent = 2;
const timeout = () => new DesignProviderError("timeout", "OpenPencil timed out");
const unavailable = () => new DesignProviderError("unsupported", "The OpenPencil renderer is not installed");
const failed = () => new DesignProviderError("upstream", "The OpenPencil renderer failed");

const failureMessages = {
  auth: ["auth", "Check the OpenPencil token and document permissions"],
  not_found: ["not_found", "OpenPencil resource not found"],
  never_saved: ["not_found", "This document has no saved version yet"],
  frame_not_found: ["not_found", "OpenPencil frame not found in the saved document"],
  no_page: ["not_found", "OpenPencil document has no page"],
  image_unavailable: ["upstream", "OpenPencil image could not be rendered within the 5 MiB limit"],
  tokens_too_large: ["upstream", "OpenPencil design tokens exceed the 1 MiB limit"],
  insecure_endpoint: ["unsupported", "OpenPencil rendering requires HTTPS or a literal loopback IP"],
  upstream: ["upstream", "OpenPencil could not render the saved document"],
} as const satisfies Record<string, readonly [DesignProviderErrorCode, string]>;

const failureSchema = z.object({
  ok: z.literal(false), code: z.enum(Object.keys(failureMessages) as (keyof typeof failureMessages)[]),
});
const fileSchema = z.object({
  image: z.string().optional(), tokens: z.literal("tokens.json").optional(), code: z.string().optional(),
});
const snapshotSchema = z.object({
  ok: z.literal(true),
  files: fileSchema,
  warnings: z.array(z.enum(["code_too_large", "font_substitutions"])).optional(),
});
const sourceSchema = z.object({ revisionId: z.uuid(), savedAt: z.iso.datetime().nullable() });
const assetSchema = z.object({ nodeId: z.string().max(128).regex(/^\d+:\d+$/), title: z.string().max(240) });
const singleSchema = z.union([snapshotSchema.extend(sourceSchema.shape), failureSchema]);
const batchSchema = z.union([
  sourceSchema.extend({ ok: z.literal(true), results: z.array(z.union([snapshotSchema, failureSchema])) }), failureSchema,
]);
const assetsSchema = z.union([z.object({ ok: z.literal(true), assets: z.array(assetSchema) }), failureSchema]);

interface RenderDocument {
  baseUrl: string;
  token: string;
  documentId: string;
}

type Artifact = "image" | "tokens" | "code";
interface Target { nodeId?: string; want: Artifact[] }
type SnapshotResult = DesignResult<{ artifacts: SnapshotArtifacts }>;
type Request = RenderDocument & (Target | { targets: Target[]; want: Artifact[] } | { want: "assets" });

type Slot = () => void;
interface Pool { active: number; queue: Slot[] }
// Next bundles can load this module more than once inside the same server process.
const state = globalThis as typeof globalThis & { chorusOpenPencilPool?: Pool };
const pool = state.chorusOpenPencilPool ??= { active: 0, queue: [] };

async function acquireSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) throw timeout();
  if (pool.active >= maxConcurrent) {
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        pool.queue.splice(pool.queue.indexOf(start), 1);
        reject(timeout());
      };
      pool.queue.push(start);
      signal.addEventListener("abort", abort, { once: true });
    });
  } else {
    pool.active++;
  }
  return () => {
    const next = pool.queue.shift();
    if (next) next();
    else pool.active--;
  };
}

function invoke(path: string, request: Request, outDir: string, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) throw timeout();
  return new Promise((resolve, reject) => {
    const extraCa = process.env.NODE_EXTRA_CA_CERTS;
    const child = spawn(process.execPath, [`--max-old-space-size=${memoryMiB}`, path], {
      cwd: outDir,
      env: {
        NODE_ENV: "production",
        NODE_EXTRA_CA_CERTS: extraCa && absolutePath(extraCa),
      },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let crashed = false;
    let exceededLimit = false;
    let size = 0;
    const chunks: Buffer[] = [];
    const kill = () => child.kill("SIGKILL");
    signal.addEventListener("abort", kill, { once: true });

    // V8's heap limit excludes CanvasKit and downloaded buffers. Check total RSS on Linux.
    let readingMemory = false;
    const watchdog = process.platform === "linux" && child.pid ? setInterval(async () => {
      if (readingMemory) return;
      readingMemory = true;
      try {
        const status = await readFile(`/proc/${child.pid}/status`, "utf8");
        const rssKiB = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1]);
        if (rssKiB > memoryMiB * 1024 && child.exitCode === null && child.signalCode === null) {
          exceededLimit = true;
          kill();
        }
      } catch {
        // A child can exit between the timer firing and the read.
      } finally {
        readingMemory = false;
      }
    }, 100) : undefined;
    watchdog?.unref();

    child.once("error", () => { crashed = true; });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4 * MiB) {
        exceededLimit = true;
        kill();
      } else {
        chunks.push(chunk);
      }
    });
    child.once("close", code => {
      clearInterval(watchdog);
      signal.removeEventListener("abort", kill);
      if (signal.aborted) return reject(timeout());
      if (code !== 0 || crashed || exceededLimit) return reject(failed());
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(failed());
      }
    });
    // A renderer dying before reading the request closes the pipe. The exit handler reports it.
    child.stdin.on("error", () => { crashed = true; });
    child.stdin.end(JSON.stringify({ ...request, outDir }));
  });
}

async function withRender<T>(
  request: Request, signal: AbortSignal, read: (reply: unknown, outDir: string) => Promise<T> | T,
): Promise<T> {
  const configuredPath = process.env.OPENPENCIL_RENDER_PATH;
  if (!configuredPath) throw unavailable();
  const path = absolutePath(configuredPath);
  const release = await acquireSlot(signal);
  let outDir: string | undefined;
  try {
    try {
      const entry = await open(path, "r");
      await entry.close();
    } catch {
      throw unavailable();
    }
    outDir = await mkdtemp(join(tmpdir(), "chorus-openpencil-"));
    const data = await invoke(path, request, outDir, signal);
    return await read(data, outDir);
  } catch (error) {
    if (error instanceof DesignProviderError) throw error;
    throw failed();
  } finally {
    try {
      if (outDir) await rm(outDir, { recursive: true, force: true });
    } catch {
      log.warn("Could not clean up OpenPencil renderer files");
    } finally {
      release();
    }
  }
}

function failureOf(reply: z.infer<typeof failureSchema>): DesignFailure {
  const [code, message] = failureMessages[reply.code];
  return { ok: false, code, message };
}

function requireSuccess<T extends { ok: true }>(reply: T | z.infer<typeof failureSchema>): T {
  if (reply.ok) return reply;
  const { code, message } = failureOf(reply);
  throw new DesignProviderError(code, message);
}

async function readArtifact(dir: string, file: string, max: number) {
  const handle = await open(join(dir, file), "r");
  try {
    const { size } = await handle.stat();
    if (size > max) throw failed();
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function readSnapshot(
  reply: z.infer<typeof snapshotSchema>, dir: string, index: number, source: z.infer<typeof sourceSchema>,
  loadTokens: () => Promise<unknown>,
): Promise<SnapshotArtifacts> {
  const { files, warnings } = reply;
  if (files.image && files.image !== `${index}.png` || files.code && files.code !== `${index}.jsx`) throw failed();
  const artifacts: SnapshotArtifacts = {
    source: { revision: source.revisionId, savedAt: source.savedAt === null ? null : new Date(source.savedAt) },
  };
  if (files.image) artifacts.image = { mime: "image/png", bytes: await readArtifact(dir, files.image, 5 * MiB) };
  if (files.tokens) artifacts.tokens = await loadTokens();
  if (files.code) artifacts.code = { lang: "jsx", text: (await readArtifact(dir, files.code, MiB)).toString("utf8") };
  if (warnings?.includes("code_too_large")) log.info("OpenPencil Tailwind JSX exceeded 1 MiB and was omitted");
  if (warnings?.includes("font_substitutions")) log.info("OpenPencil substituted fonts while rendering a snapshot");
  return artifacts;
}

async function readTokens(dir: string) {
  return JSON.parse((await readArtifact(dir, "tokens.json", MiB)).toString("utf8"));
}

export function renderSnapshot(doc: RenderDocument, target: Target, signal: AbortSignal) {
  return withRender({ ...doc, ...target }, signal, async (data, outDir) => {
    const reply = requireSuccess(singleSchema.parse(data));
    return readSnapshot(reply, outDir, 0, reply, () => readTokens(outDir));
  });
}

export function renderSnapshotBatch(doc: RenderDocument, targets: Target[], signal: AbortSignal): Promise<SnapshotResult[]> {
  return withRender({ ...doc, targets, want: ["image", "tokens", "code"] }, signal, async (data, outDir) => {
    const reply = requireSuccess(batchSchema.parse(data));
    if (reply.results.length !== targets.length) throw failed();
    let tokens: Promise<unknown> | undefined;
    const results: SnapshotResult[] = [];
    for (const [index, result] of reply.results.entries()) {
      if (!result.ok) results.push(failureOf(result));
      else {
        try {
          const artifacts = await readSnapshot(result, outDir, index, reply, () => tokens ??= readTokens(outDir));
          results.push({ ok: true, artifacts });
        } catch {
          results.push({ ok: false, code: "upstream", message: "OpenPencil snapshot artifacts could not be read" });
        }
      }
    }
    return results;
  });
}

export function renderAssets(doc: RenderDocument, signal: AbortSignal) {
  return withRender({ ...doc, want: "assets" }, signal, data => requireSuccess(assetsSchema.parse(data)).assets);
}
