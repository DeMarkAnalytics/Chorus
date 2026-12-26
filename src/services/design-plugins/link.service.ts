import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { requireEntityAccess, requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { credentialActorOf } from "./credential.service";
import { endPreview } from "./embed.service";
import { cleanTitle, LINK_SELECT, loadLink, type LinkRow } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { callDesignProvider, httpUrlOrNull } from "./provider-call";
import { DESIGN_ASSET_KINDS, DesignProviderError, type DesignAssetKind, type DesignAssetRef, type DesignResult } from "./provider";
import { snapshotSummariesFor, type DesignSnapshotDto } from "./snapshot.service";

const log = logger.child({ module: "design-plugins" });

export const MAX_LINKS_PER_TARGET = 50;

export interface DesignTarget { proposalUuid?: string; documentUuid?: string }
export type DesignLinkScope = DesignTarget & { projectUuid?: string };

export interface DesignLinkDto {
  uuid: string;
  projectUuid: string;
  proposalUuid: string | null;
  documentUuid: string | null;
  providerId: string;
  externalId: string;
  kind: string;
  url: string | null;
  title: string | null;
  createdByUuid: string;
  createdAt: string;
  // Newest snapshot of any outcome (an error row counts), and the newest successful pinned one.
  latestSnapshot: DesignSnapshotDto | null;
  pinnedSnapshot: DesignSnapshotDto | null;
}

function toDto(row: LinkRow, latest?: DesignSnapshotDto, pinned?: DesignSnapshotDto): DesignLinkDto {
  return {
    uuid: row.uuid, projectUuid: row.projectUuid, proposalUuid: row.proposalUuid, documentUuid: row.documentUuid,
    providerId: row.providerId, externalId: row.externalId, kind: row.kind, url: row.url, title: row.title,
    createdByUuid: row.createdByUuid, createdAt: row.createdAt.toISOString(),
    latestSnapshot: latest ?? null, pinnedSnapshot: pinned ?? null,
  };
}

const validation = (message: string) => new ApiError("VALIDATION_ERROR", message, 422);

function optionalUuid(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value) throw validation(`${name} must be a non-empty string`);
  return value;
}

// A link needs a proposal or a materialized document, and both must sit in one project the caller can reach.
async function resolveTarget(auth: AuthContext, target: DesignTarget, level: "viewer" | "editor"): Promise<{ projectUuid: string; proposalUuid?: string; documentUuid?: string }> {
  const proposalUuid = optionalUuid(target.proposalUuid, "proposalUuid");
  const documentUuid = optionalUuid(target.documentUuid, "documentUuid");
  if (!proposalUuid && !documentUuid) throw validation("A design link needs proposalUuid or documentUuid");
  const projects = new Set<string>();
  if (proposalUuid) projects.add((await requireEntityAccess(auth, "proposal", proposalUuid, level)).projectUuid);
  if (documentUuid) projects.add((await requireEntityAccess(auth, "document", documentUuid, level)).projectUuid);
  if (projects.size > 1) throw validation("proposalUuid and documentUuid belong to different projects");
  return { projectUuid: [...projects][0], proposalUuid, documentUuid };
}

// The provider is untrusted: kind, id and url are checked before they are stored.
export function cleanRef(ref: DesignAssetRef): { externalId: string; kind: DesignAssetKind; url: string | null; title: string | null } | null {
  if (!ref || typeof ref.externalId !== "string" || !ref.externalId || ref.externalId.length > 512) return null;
  if (!DESIGN_ASSET_KINDS.includes(ref.kind)) return null;
  return { externalId: ref.externalId, kind: ref.kind, url: httpUrlOrNull(ref.url), title: cleanTitle(ref.title) };
}

/** Every link of one proposal or document. */
function targetWhere(auth: AuthContext, target: DesignTarget) {
  return { companyUuid: auth.companyUuid, ...(target.proposalUuid ? { proposalUuid: target.proposalUuid } : { documentUuid: target.documentUuid }) };
}

async function store(auth: AuthContext, scope: Awaited<ReturnType<typeof resolveTarget>>, providerId: string, ref: DesignAssetRef): Promise<DesignResult<{ link: DesignLinkDto }>> {
  const clean = cleanRef(ref);
  if (!clean) return { ok: false, code: "upstream", message: "The design provider returned an unusable asset" };
  const where = { companyUuid: auth.companyUuid, providerId, externalId: clean.externalId, proposalUuid: scope.proposalUuid ?? null, documentUuid: scope.documentUuid ?? null };
  // The target row lock serializes concurrent links to it, so the duplicate and cap checks cannot both pass.
  const row = await prisma.$transaction(async (tx) => {
    const locked = scope.proposalUuid
      ? await tx.$queryRaw<{ projectUuid: string }[]>`SELECT "projectUuid" FROM "Proposal" WHERE "uuid" = ${scope.proposalUuid} FOR UPDATE`
      : await tx.$queryRaw<{ projectUuid: string }[]>`SELECT "projectUuid" FROM "Document" WHERE "uuid" = ${scope.documentUuid} FOR UPDATE`;
    // Deleted after the access check and before the lock: linking to it would leave an orphan.
    if (!locked.length) throw new ApiError("NOT_FOUND", "The proposal or document no longer exists", 404);
    // A move committed after the access check: the project that was authorized is no longer the target's.
    if (locked[0].projectUuid !== scope.projectUuid) throw new ApiError("CONFLICT", "The target moved to another project; try again", 409);
    const existing = await tx.designLink.findFirst({ where, select: LINK_SELECT });
    if (existing) return existing;
    const count = await tx.designLink.count({ where: targetWhere(auth, scope) });
    if (count >= MAX_LINKS_PER_TARGET) throw new ApiError("CONFLICT", `A target can hold at most ${MAX_LINKS_PER_TARGET} design links`, 409);
    return tx.designLink.create({
      data: { projectUuid: scope.projectUuid, ...where, kind: clean.kind, url: clean.url, title: clean.title, createdByUuid: auth.actorUuid },
      select: LINK_SELECT,
    });
  });
  return { ok: true, link: toDto(row) };
}

// Links an existing asset: the provider resolves a pasted URL or id. Linking the same asset twice returns the existing link.
export async function linkDesign(
  auth: AuthContext,
  input: DesignTarget & { providerId?: unknown; urlOrId?: unknown },
  opts: { requireCredential?: boolean } = {},
): Promise<DesignResult<{ link: DesignLinkDto }>> {
  requireDesignPermission(auth, "write");
  const actor = credentialActorOf(auth);
  const scope = await resolveTarget(auth, input, "editor");
  if (typeof input.providerId !== "string" || !input.providerId) throw validation("providerId is required");
  if (typeof input.urlOrId !== "string" || !input.urlOrId.trim() || input.urlOrId.length > 2048) throw validation("url must be a non-empty string up to 2048 characters");
  const urlOrId = input.urlOrId;
  const providerId = input.providerId;

  const resolved = await callDesignProvider({ companyUuid: auth.companyUuid, providerId, actors: [actor], requireCredential: opts.requireCredential }, async (provider, ctx) => ({ ref: await provider.resolve(ctx, urlOrId) }));
  if (!resolved.ok) return resolved;
  return store(auth, scope, providerId, resolved.ref);
}

// Creates a new file in the design tool and links it in one call; `unsupported` when the provider cannot create.
export async function createAndLink(
  auth: AuthContext,
  input: DesignTarget & { providerId?: unknown; title?: unknown },
  opts: { requireCredential?: boolean } = {},
): Promise<DesignResult<{ link: DesignLinkDto }>> {
  requireDesignPermission(auth, "write");
  const actor = credentialActorOf(auth);
  const scope = await resolveTarget(auth, input, "editor");
  if (typeof input.providerId !== "string" || !input.providerId) throw validation("providerId is required");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 200) throw validation("title must be 1-200 characters");
  const providerId = input.providerId;

  const created = await callDesignProvider({ companyUuid: auth.companyUuid, providerId, actors: [actor], requireCredential: opts.requireCredential }, async (provider, ctx) => {
    if (!provider.capabilities.create || !provider.createFile) throw new DesignProviderError("unsupported", "This design provider cannot create files");
    return { ref: await provider.createFile(ctx, title) };
  });
  if (!created.ok) return created;
  const stored = await store(auth, scope, providerId, created.ref);
  // The file now exists in the design tool; a failed save leaves it unlinked, so make that findable.
  if (!stored.ok) log.error({ providerId, externalId: created.ref.externalId }, "Design file created but not linked");
  return stored;
}

// Snapshots go with the link (onDelete: Cascade).
export async function unlinkDesign(auth: AuthContext, linkUuid: string): Promise<{ uuid: string }> {
  requireDesignPermission(auth, "write");
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "editor");
  // Lock first so a snapshot insert in flight lands before the cascade, not after it.
  const grant = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "uuid" FROM "DesignLink" WHERE "uuid" = ${link.uuid} FOR UPDATE`;
    const where = { uuid: link.uuid, companyUuid: auth.companyUuid };
    const row = await tx.designLink.findFirst({ where, select: { embedGrant: true } });
    await tx.designLink.deleteMany({ where });
    return row?.embedGrant;
  });
  if (grant) await endPreview(auth, link, grant);
  return { uuid: link.uuid };
}

/** How many designs a proposal or document has linked, under the same checks as listing them. */
export async function countLinks(auth: AuthContext, scope: DesignTarget): Promise<number> {
  requireDesignPermission(auth, "read");
  const target = await resolveTarget(auth, scope, "viewer");
  return prisma.designLink.count({ where: targetWhere(auth, target) });
}

export async function listLinks(auth: AuthContext, scope: DesignLinkScope): Promise<DesignLinkDto[]> {
  requireDesignPermission(auth, "read");
  const projectUuid = optionalUuid(scope.projectUuid, "projectUuid");
  const given = [scope.proposalUuid, scope.documentUuid, projectUuid].filter((v) => v !== undefined && v !== null);
  if (given.length !== 1) throw validation("Provide exactly one of proposalUuid, documentUuid or projectUuid");

  let where: { companyUuid: string; proposalUuid?: string; documentUuid?: string; projectUuid?: string };
  if (projectUuid) {
    await requireProjectAccess(auth, projectUuid, "viewer");
    where = { companyUuid: auth.companyUuid, projectUuid };
  } else {
    const target = await resolveTarget(auth, scope, "viewer");
    where = targetWhere(auth, target);
  }
  const rows = await prisma.designLink.findMany({ where, orderBy: { createdAt: "asc" }, take: 500, select: LINK_SELECT });
  return toLinkDtos(rows);
}

/** Rows as DTOs with their snapshot summaries, in the order given. Shared with the project-wide list of the Documents page. */
export async function toLinkDtos(rows: LinkRow[]): Promise<DesignLinkDto[]> {
  const { latest, pinned } = await snapshotSummariesFor(rows.map((r) => r.uuid));
  return rows.map((row) => toDto(row, latest.get(row.uuid), pinned.get(row.uuid)));
}
