import { z } from "zod";
import { DesignProviderError, type DesignAssetRef, type DesignProvider, type ProviderContext } from "../provider";
import { safeUrl } from "./safe-url";

// OpenPencil Cloud 0.18.0, packages/cloud/src/contract/{api/,}{documents,sharing}.ts
const url = z.string().transform(safeUrl).pipe(z.string());
const configSchema = z.strictObject({ baseUrl: url, workspaceId: z.uuid(), mcpUrl: url.optional() });
const documentSchema = z.object({
  document: z.object({ id: z.uuid(), name: z.string(), currentRevisionId: z.uuid().nullable() }),
});
const shareSchema = z.object({
  id: z.uuid(), documentId: z.uuid(), permission: z.literal("view"), expiresAt: z.iso.datetime(),
});
const secretSchema = z.string().regex(/^[a-f0-9]{48}$/);
const createdShare = z.object({ share: shareSchema, secret: secretSchema });
const updatedShare = z.object({ share: shareSchema });
const grantSchema = z.tuple([z.uuid(), secretSchema]);
const lifetime = 90 * 86_400_000;
const invalidAsset = () => new DesignProviderError("not_found", "Invalid OpenPencil document or frame address");
const upstream = () => new DesignProviderError("upstream", "OpenPencil could not complete the request");

function config(ctx: ProviderContext) {
  const parsed = configSchema.safeParse(ctx.config);
  if (!parsed.success) throw new DesignProviderError("unsupported", "Configure the OpenPencil server and workspace first");
  return parsed.data;
}

function documentId(ref: DesignAssetRef) {
  const [id, node, ...extra] = ref.externalId.split("/");
  if (!z.uuid().safeParse(id).success || extra.length ||
      !(ref.kind === "file" && node === undefined || ref.kind === "frame" && node && /^\d+:\d+$/.test(node))) {
    throw invalidAsset();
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

function asset(base: string, doc: z.infer<typeof documentSchema>["document"], node?: string): DesignAssetRef {
  return {
    providerId: "openpencil", kind: node ? "frame" : "file",
    externalId: node ? doc.id + "/" + node : doc.id,
    url: base + "/documents/" + doc.id + (node ? "#node=" + node : ""),
    title: node ? doc.name + " · " + node : doc.name,
  };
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
    if (response.ok || response.status === 409) data = await response.json();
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
async function setExpiry(ctx: ProviderContext, ref: DesignAssetRef, grant: string, expiresAt: Date) {
  const [shareId] = readGrant(grant);
  const id = documentId(ref);
  const { share } = await request(ctx, "/documents/" + id + "/shares/" + shareId, updatedShare, "PATCH", { expiresAt });
  if (share.id !== shareId || share.documentId !== id || Date.parse(share.expiresAt) !== expiresAt.getTime()) throw upstream();
  return { expiresAt };
}

export function createOpenPencilProvider(): DesignProvider {
  return {
    id: "openpencil",
    displayName: "OpenPencil",
    capabilities: { embed: true, liveSession: true, create: true, snapshot: [] },
    validateConfig(input) {
      const parsed = configSchema.safeParse(input);
      return parsed.success ? { ok: true, config: parsed.data } : {
        ok: false, error: "Provide baseUrl and a workspaceId UUID, with optional mcpUrl. Use plain HTTP(S) URLs without credentials, queries or fragments.",
      };
    },
    async resolve(ctx, input) {
      const { baseUrl } = config(ctx);
      const { id, node } = parseAddress(input, baseUrl);
      const doc = await summary(ctx, id);
      if (node && !doc.currentRevisionId) throw new DesignProviderError("not_found", "This document has no saved version yet");
      return asset(baseUrl, doc, node);
    },
    async createFile(ctx, name) {
      const { baseUrl, workspaceId } = config(ctx);
      const { document } = await request(ctx, "/workspaces/" + workspaceId + "/documents", documentSchema, "POST", { name });
      return asset(baseUrl, document);
    },
    async editorUrl(ctx, ref) {
      return config(ctx).baseUrl + "/documents/" + documentId(ref);
    },
    agentConnection(ctx) {
      const parsed = configSchema.safeParse(ctx.config);
      if (!parsed.success) return null;
      return {
        serverName: "openpencil", transport: "http", auth: "bearer", credential: "design-credential",
        url: parsed.data.mcpUrl ?? parsed.data.baseUrl + "/mcp",
        preconditions: ["Run chorus design-tab start --url <document-address> under your own OpenPencil account before editing."],
      };
    },
    async openEmbed(ctx, ref) {
      if (ref.kind !== "file") return null;
      const id = documentId(ref);
      if (!(await summary(ctx, id)).currentRevisionId) return null;
      const expiresAt = new Date(Date.now() + lifetime);
      const { share, secret } = await request(ctx, "/documents/" + id + "/shares", createdShare, "POST", { permission: "view", expiresAt });
      if (share.documentId !== id || Date.parse(share.expiresAt) !== expiresAt.getTime()) throw upstream();
      return { grant: share.id + "#" + secret, expiresAt };
    },
    async renewEmbed(ctx, ref, grant) {
      return setExpiry(ctx, ref, grant, new Date(Date.now() + lifetime));
    },
    async closeEmbed(ctx, ref, grant) {
      await setExpiry(ctx, ref, grant, new Date());
    },
    async embedUrl(ctx, ref, grant) {
      if (ref.kind !== "file" || !grant) return null;
      const [id, secret] = readGrant(grant);
      return config(ctx).baseUrl + "/embed/share/" + id + "#" + secret;
    },
    async snapshot() {
      throw new DesignProviderError("unsupported", "OpenPencil snapshots are not available yet");
    },
  };
}
