import { spawn } from "node:child_process";
import { open, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve as absolutePath } from "node:path";
import { z } from "zod";
import { PRODUCT_NAME } from "@/lib/brand";
import logger from "@/lib/logger";
import { DesignProviderError, type DesignFailure, type DesignProviderErrorCode, type SnapshotBatch, type SnapshotArtifacts } from "../provider";

const log = logger.child({ module: "openpencil-render" });
const MiB = 1024 * 1024;
const memoryMiB = 1536;
const maxConcurrent = process.env.OPENPENCIL_RENDER_CONCURRENCY === "1" ? 1 : 2;

// Why the renderer process itself failed. Only these words, an exit code and a signal name are ever logged:
// the renderer's output and error text can contain the token.
type ProcessFailure =
  | "timeout" | "not_installed" | "workspace_failed" | "spawn_failed" | "memory_limit" | "output_limit"
  | "killed" | "crashed" | "invalid_output" | "invalid_artifacts";

function logProcessFailure(reason: ProcessFailure, detail: { exitCode?: number | null; signal?: NodeJS.Signals | null } = {}) {
  log.warn({ reason, ...detail }, "OpenPencil renderer failed");
}

function processFailure(...failure: Parameters<typeof logProcessFailure>) {
  logProcessFailure(...failure);
  const [reason] = failure;
  if (reason === "timeout") return new DesignProviderError("timeout", "OpenPencil timed out");
  if (reason === "not_installed") return new DesignProviderError("unsupported", "The OpenPencil renderer is not installed");
  return new DesignProviderError("upstream", "The OpenPencil renderer failed");
}

const stepFailed = ["upstream", "OpenPencil could not render the saved document"] as const;
const failureMessages = {
  auth: ["auth", "Check the OpenPencil token and document permissions"],
  not_found: ["not_found", "OpenPencil resource not found"],
  never_saved: ["not_found", "This document has no saved version yet"],
  frame_not_found: ["not_found", "OpenPencil frame not found in the saved document"],
  no_page: ["not_found", "OpenPencil document has no page"],
  image_unavailable: ["upstream", "OpenPencil could not draw an image of this design"],
  tokens_too_large: ["upstream", "OpenPencil design tokens exceed the 1 MiB limit"],
  document_too_large: ["upstream", "The OpenPencil revision and its images exceed the renderer's 384 MiB download limit"],
  untrusted_storage: ["upstream", "OpenPencil returned a storage address outside the allowed origins or transport"],
  insecure_endpoint: ["unsupported", "OpenPencil rendering requires HTTPS or a literal loopback IP"],
  certificate: ["upstream", `${PRODUCT_NAME} does not trust the OpenPencil server's certificate`],
  // People see one message for these. The code in the log says which step failed.
  network: stepFailed, api_status: stepFailed, wrong_document: stepFailed, download: stepFailed, storage: stepFailed,
  storage_certificate: stepFailed, redirect: stepFailed,
  unreadable_document: stepFailed, tokens_failed: stepFailed, render_failed: stepFailed, unknown: stepFailed,
} as const satisfies Record<string, readonly [DesignProviderErrorCode, string]>;

const failureSchema = z.object({
  ok: z.literal(false), code: z.enum(Object.keys(failureMessages) as (keyof typeof failureMessages)[]),
  // The HTTP status of an `api_status` failure.
  status: z.number().int().min(100).max(599).optional().catch(undefined),
});
const fileSchema = z.object({
  image: z.string().optional(), tokens: z.literal("tokens.json").optional(), code: z.string().optional(),
});
const warningMessages = {
  code_too_large: "OpenPencil Tailwind JSX exceeded 1 MiB and was omitted",
  font_substitutions: "OpenPencil substituted fonts while rendering a snapshot",
  image_reduced_pixel_limit: "OpenPencil design exceeded the 8192 × 8192 pixel render limit, so its image was stored at a reduced size",
  image_reduced_byte_limit: "OpenPencil image exceeded 5 MiB at full size and was stored at a reduced size",
} as const;
// These are logged like the others, and also recorded on the snapshot for the people who look at the image.
const reducedWarnings: ReadonlySet<keyof typeof warningMessages> = new Set(["image_reduced_pixel_limit", "image_reduced_byte_limit"] as const);
const snapshotSchema = z.object({
  ok: z.literal(true),
  title: z.string().max(240).optional(),
  files: fileSchema,
  warnings: z.array(z.enum(Object.keys(warningMessages) as (keyof typeof warningMessages)[])).optional(),
});
const sourceSchema = z.object({ revisionId: z.uuid(), savedAt: z.iso.datetime().nullable() });
const assetSchema = z.object({ nodeId: z.string().max(128).regex(/^\d+:\d+$/), title: z.string().max(240) });
const singleSchema = z.union([snapshotSchema.extend(sourceSchema.shape), failureSchema]);
const batchSchema = z.union([
  sourceSchema.extend({ ok: z.literal(true), results: z.array(z.union([snapshotSchema, failureSchema])) }), failureSchema,
]);
const assetsSchema = z.union([z.object({ ok: z.literal(true), revisionId: z.uuid(), assets: z.array(assetSchema) }), failureSchema]);

interface RenderDocument {
  baseUrl: string;
  token: string;
  documentId: string;
}

type Artifact = "image" | "tokens" | "code";
interface Target { nodeId?: string; want: Artifact[] }
type Request = RenderDocument & (Target | { targets: Target[]; want: Artifact[] } | { want: "assets"; nodeId?: string });

type Slot = () => void;
interface Pool { active: number; queue: Slot[] }
// Next bundles can load this module more than once inside the same server process.
const state = globalThis as typeof globalThis & { chorusOpenPencilPool?: Pool };
const pool = state.chorusOpenPencilPool ??= { active: 0, queue: [] };

async function acquireSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) throw processFailure("timeout");
  if (pool.active >= maxConcurrent) {
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        pool.queue.splice(pool.queue.indexOf(start), 1);
        reject(processFailure("timeout"));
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
  if (signal.aborted) throw processFailure("timeout");
  return new Promise((resolve, reject) => {
    const extraCa = process.env.NODE_EXTRA_CA_CERTS;
    const child = spawn(process.execPath, [`--max-old-space-size=${memoryMiB}`, path], {
      cwd: outDir,
      env: {
        NODE_ENV: "production",
        OPENPENCIL_RENDER_STORAGE_ORIGINS: process.env.OPENPENCIL_RENDER_STORAGE_ORIGINS,
        NODE_EXTRA_CA_CERTS: extraCa && absolutePath(extraCa),
      },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let stopped: ProcessFailure | undefined;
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
          stopped ??= "memory_limit";
          kill();
        }
      } catch {
        // A child can exit between the timer firing and the read.
      } finally {
        readingMemory = false;
      }
    }, 100) : undefined;
    watchdog?.unref();

    let brokenPipe = false;
    child.once("error", () => { stopped = "spawn_failed"; });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4 * MiB) {
        stopped ??= "output_limit";
        kill();
      } else {
        chunks.push(chunk);
      }
    });
    child.once("close", (exitCode, signalName) => {
      clearInterval(watchdog);
      signal.removeEventListener("abort", kill);
      if (signal.aborted) return reject(processFailure("timeout"));
      if (stopped) return reject(processFailure(stopped));
      // A kill that Chorus did not send is usually the kernel's memory killer.
      if (signalName) return reject(processFailure(signalName === "SIGKILL" ? "killed" : "crashed", { signal: signalName }));
      if (exitCode !== 0 || brokenPipe) return reject(processFailure("crashed", { exitCode }));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(processFailure("invalid_output"));
      }
    });
    // A renderer dying before reading the request closes the pipe. The exit handler reports it.
    child.stdin.on("error", () => { brokenPipe = true; });
    child.stdin.end(JSON.stringify({ ...request, outDir }));
  });
}

async function startRender(request: Request, signal: AbortSignal) {
  const configuredPath = process.env.OPENPENCIL_RENDER_PATH;
  if (!configuredPath) throw processFailure("not_installed");
  const path = absolutePath(configuredPath);
  const release = await acquireSlot(signal);
  let outDir: string | undefined;
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    try {
      if (outDir) await rm(outDir, { recursive: true, force: true });
    } catch {
      log.warn("Could not clean up OpenPencil renderer files");
    } finally {
      release();
    }
  };

  try {
    try {
      const entry = await open(path, "r");
      await entry.close();
    } catch {
      throw processFailure("not_installed");
    }
    try {
      outDir = await mkdtemp(join(tmpdir(), "chorus-openpencil-"));
    } catch {
      throw processFailure("workspace_failed");
    }
    const data = await invoke(path, request, outDir, signal);
    return { data, outDir, dispose };
  } catch (error) {
    await dispose();
    // Node reports some failures to start a process on the child and throws the others. A child it could
    // not give pipes to has none, which throws above as well.
    throw error instanceof DesignProviderError ? error : processFailure("spawn_failed");
  }
}

async function withRender<T>(
  request: Request, signal: AbortSignal, read: (reply: unknown, outDir: string) => Promise<T> | T,
): Promise<T> {
  const workspace = await startRender(request, signal);
  try {
    return await read(workspace.data, workspace.outDir);
  } catch (error) {
    if (error instanceof DesignProviderError) throw error;
    throw processFailure("invalid_artifacts");
  } finally {
    await workspace.dispose();
  }
}

function failureOf(reply: z.infer<typeof failureSchema>): DesignFailure {
  const [code, message] = failureMessages[reply.code];
  const detail = { reason: reply.code, status: reply.status };
  // A design that is missing or was never saved is an answer, not a fault.
  if (code === "not_found") log.info(detail, "OpenPencil had nothing to render");
  else log.warn(detail, "OpenPencil render failed");
  return { ok: false, code, message };
}

// The renderer's reply is checked before use. A reply of the wrong shape is never logged or returned.
function parseReply<T>(schema: z.ZodType<T>, data: unknown): T {
  const reply = schema.safeParse(data);
  if (!reply.success) throw processFailure("invalid_output");
  return reply.data;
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
    if (size > max) throw processFailure("invalid_artifacts");
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function readSnapshot(
  reply: z.infer<typeof snapshotSchema>, dir: string, index: number, source: z.infer<typeof sourceSchema>,
  loadTokens: () => Promise<unknown>,
): Promise<SnapshotArtifacts> {
  const { files, title, warnings } = reply;
  if (files.image && files.image !== `${index}.png` || files.code && files.code !== `${index}.jsx`) throw processFailure("invalid_artifacts");
  const artifacts: SnapshotArtifacts = {
    source: { revision: source.revisionId, savedAt: source.savedAt === null ? null : new Date(source.savedAt) },
  };
  if (title) artifacts.title = title;
  if (files.image) {
    artifacts.image = { mime: "image/png", bytes: await readArtifact(dir, files.image, 5 * MiB) };
    if (warnings?.some(warning => reducedWarnings.has(warning))) artifacts.image.reduced = true;
  }
  if (files.tokens) artifacts.tokens = await loadTokens();
  if (files.code) artifacts.code = { lang: "jsx", text: (await readArtifact(dir, files.code, MiB)).toString("utf8") };
  for (const warning of new Set(warnings)) log.info(warningMessages[warning]);
  return artifacts;
}

async function readTokens(dir: string) {
  return JSON.parse((await readArtifact(dir, "tokens.json", MiB)).toString("utf8"));
}

export function renderSnapshot(doc: RenderDocument, target: Target, signal: AbortSignal) {
  return withRender({ ...doc, ...target }, signal, async (data, outDir) => {
    const reply = requireSuccess(parseReply(singleSchema, data));
    return readSnapshot(reply, outDir, 0, reply, () => readTokens(outDir));
  });
}

export async function renderSnapshotBatch(doc: RenderDocument, targets: Target[], signal: AbortSignal): Promise<SnapshotBatch> {
  const { data, outDir, dispose } = await startRender({ ...doc, targets, want: ["image", "tokens", "code"] }, signal);
  try {
    const reply = requireSuccess(parseReply(batchSchema, data));
    if (reply.results.length !== targets.length) throw processFailure("invalid_output");
    let tokens: Promise<unknown> | undefined;
    return {
      async read(index) {
        const result = reply.results[index];
        if (!result.ok) return failureOf(result);
        try {
          const artifacts = await readSnapshot(result, outDir, index, reply, () => tokens ??= readTokens(outDir));
          return { ok: true, artifacts };
        } catch (error) {
          if (!(error instanceof DesignProviderError)) logProcessFailure("invalid_artifacts");
          return { ok: false, code: "upstream", message: "OpenPencil snapshot artifacts could not be read" };
        }
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// `nodeId` also names one layer that the list leaves out, such as a nested frame or a component.
export function renderAssets(doc: RenderDocument, signal: AbortSignal, nodeId?: string) {
  return withRender({ ...doc, want: "assets", ...(nodeId && { nodeId }) }, signal, data => {
    const { revisionId, assets } = requireSuccess(parseReply(assetsSchema, data));
    return { revisionId, assets };
  });
}
