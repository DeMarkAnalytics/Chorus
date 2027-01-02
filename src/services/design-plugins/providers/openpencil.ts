import { z } from "zod";
import { DesignProviderError, type DesignAssetRef, type DesignProvider, type ProviderContext } from "../provider";
import { renderAssets, renderSnapshot, renderSnapshotBatch } from "../openpencil/render-client";
import { safeUrl } from "./safe-url";

// OpenPencil Cloud 0.19.0, packages/cloud/src/contract/{api/,}{documents,sharing}.ts
const url = z.string().transform(safeUrl).pipe(z.string());
const configSchema = z.strictObject({ baseUrl: url, workspaceId: z.uuid(), mcpUrl: url.optional() })
  .refine(({ baseUrl }) => {
    const allowed = process.env.DESIGN_PLUGIN_OPENPENCIL_BASE_URL;
    return allowed === undefined || baseUrl === safeUrl(allowed);
  });
const documentSchema = z.object({
  document: z.object({ id: z.uuid(), name: z.string(), currentRevisionId: z.uuid().nullable() }),
});
const shareSchema = z.object({
  id: z.uuid(), documentId: z.uuid(), permission: z.literal("view"), expiresAt: z.iso.datetime(),
});
// A guest can have view access even when the same link grants signed-in users edit access.
const viewResolution = z.object({
  resolution: z.object({ documentId: z.uuid(), linkPermission: z.literal("view"), permission: z.literal("view") }),
});
const secretSchema = z.string().regex(/^[a-f0-9]{48}$/);
const createdShare = z.object({ share: shareSchema, secret: secretSchema });
const updatedShare = z.object({ share: shareSchema.extend({ permission: z.enum(["view", "edit"]) }) });
const grantSchema = z.tuple([z.uuid(), secretSchema]);
const lifetime = 90 * 86_400_000;
const invalidAsset = () => new DesignProviderError("not_found", "Invalid OpenPencil document or frame address");
const upstream = () => new DesignProviderError("upstream", "OpenPencil could not complete the request");

function config(ctx: ProviderContext) {
  const parsed = configSchema.safeParse(ctx.config);
  if (!parsed.success) throw new DesignProviderError("unsupported", "Configure the OpenPencil server and workspace first");
  return parsed.data;
}

function documentId(ctx: ProviderContext, ref: DesignAssetRef) {
  const [id, node, ...extra] = ref.externalId.split("/");
  if (!z.uuid().safeParse(id).success || extra.length ||
      !(ref.kind === "file" && node === undefined || ref.kind === "frame" && node && /^\d+:\d+$/.test(node))) {
    throw invalidAsset();
  }
  // The same document UUID can exist on a second Cloud deployment.
  if (ref.url && ref.url !== config(ctx).baseUrl + "/documents/" + id + (node ? "#node=" + node : "")) {
    throw new DesignProviderError("not_found", "This link belongs to another OpenPencil server. Unlink it and link the correct document.");
  }
  return id;
}

function parseAddress(input: string, base: string) {
  let address = input.trim();
  if (/^https?:\/\//i.test(address)) {
    // Reject ambiguous paths before URL parsing can collapse them into another document.
    if (/[\\\t\r\n]/.test(address) || address.split("/").some(part => /^(?:\.|%2e){1,2}$/i.test(part)) ||
        !URL.canParse(address)) throw invalidAsset();
    const parsed = new URL(address);
    const prefix = base + "/documents/";
    if (parsed.username || parsed.password || !parsed.href.startsWith(prefix)) throw invalidAsset();
    address = parsed.href.slice(prefix.length);
    if (address.includes("/")) throw invalidAsset();
  }
  // The frame picker passes back the canonical externalId as well.
  const match = /^([^/#?]+)(?:(?:#node=|\/)(\d+:\d+))?$/.exec(address);
  if (!match || !z.uuid().safeParse(match[1]).success) throw invalidAsset();
  return { id: match[1].toLowerCase(), node: match[2] };
}

function asset(base: string, doc: z.infer<typeof documentSchema>["document"], node?: string, name?: string): DesignAssetRef {
  const url = base + "/documents/" + doc.id + (node ? "#node=" + node : "");
  if (url.length > 2048) throw invalidAsset();
  return {
    providerId: "openpencil", kind: node ? "frame" : "file",
    externalId: node ? doc.id + "/" + node : doc.id,
    url,
    title: node ? name || doc.name + " · " + node : doc.name,
  };
}

// Summary and share replies contain metadata only. Bound the decoded stream too,
// since compressed or chunked replies can omit a useful Content-Length.
async function readMetadata(response: Response): Promise<unknown> {
  const limit = 1024 * 1024;
  if (!response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw upstream();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw upstream();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

// Only locally constructed paths reach fetch. Never follow redirects with a personal token,
// and never propagate upstream errors or response bodies to the generic provider logger.
async function request<T>(ctx: ProviderContext, path: string, schema: z.ZodType<T>,
  method: "GET" | "POST" | "PATCH" = "GET", body?: object): Promise<T> {
  if (!ctx.credential || (method !== "GET" && ctx.credentialScope === "read")) {
    throw new DesignProviderError("auth", "Connect an OpenPencil token with the required access");
  }
  const { baseUrl } = config(ctx);
  let response: Response;
  let data: unknown;
  try {
    response = await fetch(baseUrl + "/api" + path, {
      method, signal: ctx.signal, redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer " + ctx.credential, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    if (response.ok || response.status === 409) data = await readMetadata(response);
    // Release unused error bodies. A cleanup failure must not mask the HTTP status.
    else await response.body?.cancel().catch(() => undefined);
  } catch {
    if (ctx.signal.aborted) throw new DesignProviderError("timeout", "OpenPencil timed out");
    throw upstream();
  }
  if (response.status === 401 || response.status === 403) {
    throw new DesignProviderError("auth", "Check the OpenPencil token and document permissions");
  }
  if (response.status === 404) throw new DesignProviderError("not_found", "OpenPencil resource not found");
  if (response.status === 409 && z.object({ error: z.object({ code: z.literal("editor_not_open") }) }).safeParse(data).success) {
    throw new DesignProviderError("editor_not_open", "Open the document in a signed-in editor first");
  }
  if (response.status !== (method === "POST" ? 201 : 200)) throw upstream();
  const result = schema.safeParse(data);
  if (!result.success) throw upstream();
  return result.data;
}

async function summary(ctx: ProviderContext, id: string) {
  const { document } = await request(ctx, "/documents/" + id + "/summary", documentSchema);
  if (document.id !== id) throw upstream();
  return document;
}

function readGrant(grant: string) {
  const parsed = grantSchema.safeParse(grant.split("#"));
  if (!parsed.success) throw new DesignProviderError("not_found", "Invalid OpenPencil preview");
  return parsed.data;
}

// Expire the link in place. Revocation would also disconnect everyone editing the document.
async function setExpiry(ctx: ProviderContext, ref: DesignAssetRef, grant: string, changes: { expiresAt: Date; permission?: "view" }) {
  const [shareId] = readGrant(grant);
  const id = documentId(ctx, ref);
  const { share } = await request(ctx, "/documents/" + id + "/shares/" + shareId, updatedShare, "PATCH", changes);
  // A Cloud owner may change a share in place. Never reuse a confirmed edit grant
  // through the transient-error fallback. The session can create a new view grant.
  if (changes.permission && share.permission !== "view") {
    throw new DesignProviderError("not_found", "The OpenPencil view-only share is no longer available");
  }
  const { expiresAt } = changes;
  if (share.id !== shareId || share.documentId !== id || Date.parse(share.expiresAt) !== expiresAt.getTime()) throw upstream();
  return { expiresAt };
}

function renderDocument(ctx: ProviderContext, id: string) {
  if (!ctx.credential) throw new DesignProviderError("auth", "Connect an OpenPencil token with the required access");
  return { baseUrl: config(ctx).baseUrl, token: ctx.credential, documentId: id };
}

// Frame names by saved revision, so frames linked after the picker or one after another reuse one read.
// On globalThis because Next bundles can load this module more than once (see the render pool).
const state = globalThis as typeof globalThis & { chorusOpenPencilNames?: Map<string, Map<string, string>> };
const frameNames = state.chorusOpenPencilNames ??= new Map();
const maxNamedRevisions = 20;
// Half of the 30-second deadline for linking, counted from its start, so a slow server still links under the fallback title.
const nameTimeout = 15_000;
const revisionKey = (baseUrl: string, id: string, revision: string) => JSON.stringify([baseUrl, id, revision]);

async function listFrames(ctx: ProviderContext, id: string, signal: AbortSignal, node?: string) {
  const doc = renderDocument(ctx, id);
  const { revisionId, assets } = await renderAssets(doc, signal, node);
  const key = revisionKey(doc.baseUrl, id, revisionId);
  const names = frameNames.get(key) ?? new Map<string, string>();
  for (const { nodeId, title } of assets) names.set(nodeId, title);
  frameNames.delete(key);
  frameNames.set(key, names);
  if (frameNames.size > maxNamedRevisions) frameNames.delete(frameNames.keys().next().value!);
  return { names, assets };
}

// Only call after the document's summary was read with this caller's token: that is the access check for a stored name.
async function frameName(ctx: ProviderContext, id: string, revision: string, node: string, limit: AbortSignal) {
  let name = frameNames.get(revisionKey(config(ctx).baseUrl, id, revision))?.get(node);
  try {
    name ??= (await listFrames(ctx, id, AbortSignal.any([ctx.signal, limit]), node)).names.get(node);
  } catch {
    // The renderer client has logged why. A missing name must not stop the link.
  }
  // A frame without a name is listed by its layer ID.
  return name === node ? undefined : name;
}

function snapshotTarget(ref: DesignAssetRef) {
  const nodeId = ref.externalId.split("/")[1];
  const want: ("image" | "tokens" | "code")[] = ["image", "tokens"];
  if (nodeId) want.push("code");
  return { nodeId, want };
}

export function createOpenPencilProvider(): DesignProvider {
  return {
    id: "openpencil",
    displayName: "OpenPencil",
    capabilities: { embed: true, liveSession: true, create: true, snapshot: ["image", "tokens", "code"] },
    validateConfig(input) {
      const parsed = configSchema.safeParse(input);
      return parsed.success ? { ok: true, config: parsed.data } : {
        ok: false, error: "Provide baseUrl and a workspaceId UUID, with optional mcpUrl. Use plain HTTP(S) URLs without credentials, queries or fragments and match any deployment restriction on baseUrl.",
      };
    },
    async resolve(ctx, input) {
      const { baseUrl } = config(ctx);
      const { id, node } = parseAddress(input, baseUrl);
      const nameLimit = AbortSignal.timeout(nameTimeout);
      const doc = await summary(ctx, id);
      if (node && !doc.currentRevisionId) throw new DesignProviderError("not_found", "This document has no saved version yet");
      return asset(baseUrl, doc, node, node && doc.currentRevisionId ? await frameName(ctx, id, doc.currentRevisionId, node, nameLimit) : undefined);
    },
    async createFile(ctx, name) {
      const { baseUrl, workspaceId } = config(ctx);
      const { document } = await request(ctx, "/workspaces/" + workspaceId + "/documents", documentSchema, "POST", { name });
      return asset(baseUrl, document);
    },
    async editorUrl(ctx, ref) {
      return config(ctx).baseUrl + "/documents/" + documentId(ctx, ref);
    },
    agentConnection(ctx) {
      const parsed = configSchema.safeParse(ctx.config);
      if (!parsed.success) return null;
      return {
        serverName: "openpencil", transport: "http", auth: "bearer", credential: "design-credential",
        url: parsed.data.mcpUrl ?? parsed.data.baseUrl + "/mcp",
        preconditions: ["For a root-level HTTPS or local development server, run chorus design-tab start --url <document-address> --email <email> --password-file <path> before editing. For other deployments, open the document in a signed-in browser tab."],
      };
    },
    async openEmbed(ctx, ref) {
      if (ref.kind !== "file") return null;
      const id = documentId(ctx, ref);
      if (!(await summary(ctx, id)).currentRevisionId) return null;
      const expiresAt = new Date(Date.now() + lifetime);
      const { share, secret } = await request(ctx, "/documents/" + id + "/shares", createdShare, "POST", { permission: "view", expiresAt });
      if (share.documentId !== id || Date.parse(share.expiresAt) !== expiresAt.getTime()) throw upstream();
      return { grant: share.id + "#" + secret, expiresAt };
    },
    async renewEmbed(ctx, ref, grant) {
      return setExpiry(ctx, ref, grant, { permission: "view", expiresAt: new Date(Date.now() + lifetime) });
    },
    async closeEmbed(ctx, ref, grant) {
      await setExpiry(ctx, ref, grant, { expiresAt: new Date() });
    },
    async canReuseEmbed(ctx, ref, grant) {
      const id = documentId(ctx, ref);
      const [shareId, secret] = readGrant(grant);
      const { baseUrl } = config(ctx);
      // Cloud owners can change a share in place. Resolve it as a guest, never
      // with the current writer's token. A failed check must not reveal the URL.
      try {
        const response = await fetch(baseUrl + "/api/shares/" + shareId + "/resolve", {
          method: "POST", signal: ctx.signal, redirect: "error", cache: "no-store", credentials: "omit",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }),
        });
        if (response.status !== 200) {
          await response.body?.cancel();
          return false;
        }
        const result = viewResolution.safeParse(await readMetadata(response));
        return result.success && result.data.resolution.documentId === id;
      } catch {
        return false;
      }
    },
    async embedUrl(ctx, ref, grant) {
      if (ref.kind !== "file" || !grant) return null;
      documentId(ctx, ref);
      const [id, secret] = readGrant(grant);
      return config(ctx).baseUrl + "/embed/share/" + id + "#" + secret;
    },
    async snapshot(ctx, ref) {
      const doc = renderDocument(ctx, documentId(ctx, ref));
      return renderSnapshot(doc, snapshotTarget(ref), ctx.signal);
    },
    // The revision belongs to the whole file: it changes when any frame is saved.
    async currentRevision(ctx, ref) {
      return (await summary(ctx, documentId(ctx, ref))).currentRevisionId;
    },
    snapshotBatch: {
      groupKey: ref => JSON.stringify([ref.externalId.split("/")[0], ref.url?.split("#")[0]]),
      async capture(ctx, refs) {
        const id = documentId(ctx, refs[0]);
        if (refs.some(ref => documentId(ctx, ref) !== id)) throw invalidAsset();
        return renderSnapshotBatch(renderDocument(ctx, id), refs.map(snapshotTarget), ctx.signal);
      },
    },
    async listAssets(ctx, file) {
      if (file.kind !== "file") throw invalidAsset();
      const id = documentId(ctx, file);
      const { baseUrl } = config(ctx);
      const { assets } = await listFrames(ctx, id, ctx.signal);
      return assets.map(({ nodeId, title }) => ({
        ...asset(baseUrl, { id, name: title, currentRevisionId: null }, nodeId), title,
      }));
    },
  };
}
