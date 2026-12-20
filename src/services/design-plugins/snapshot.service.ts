import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { createActivity } from "@/services/activity.service";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { credentialActorOf } from "./credential.service";
import type { CredentialActor } from "./credential-cleanup";
import { LINK_SELECT, refOfLink, type LinkRow } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { callDesignProvider } from "./provider-call";
import { DesignProviderError, type DesignFailure, type DesignProviderErrorCode, type DesignResult, type SnapshotArtifacts } from "./provider";

const log = logger.child({ module: "design-plugins" });

const MB = 1024 * 1024;
export const SNAPSHOT_LIMITS = { image: 5 * MB, tokens: MB, code: MB } as const;
const IMAGE_MIMES: ReadonlySet<string> = new Set(["image/png", "image/svg+xml"]);

export type SnapshotTrigger = "manual" | "proposal_submit" | "proposal_approve";

// Metadata only: never selects `image`, `tokens` or `code`.
const META_SELECT = {
  uuid: true, linkUuid: true, trigger: true, pinned: true, imageMime: true, error: true, createdByUuid: true, createdAt: true,
} as const;

interface SnapshotMetaRow {
  uuid: string;
  linkUuid: string;
  trigger: string;
  pinned: boolean;
  imageMime: string | null;
  error: string | null;
  createdByUuid: string;
  createdAt: Date;
}

export interface DesignSnapshotDto {
  uuid: string;
  linkUuid: string;
  trigger: string;
  pinned: boolean;
  createdAt: string;
  createdByUuid: string;
  error: string | null;
  imageMime: string | null;
  // Relative REST path of the image bytes; null when the snapshot has no image.
  imageUrl: string | null;
}

export function toSnapshotDto(row: SnapshotMetaRow): DesignSnapshotDto {
  return {
    uuid: row.uuid,
    linkUuid: row.linkUuid,
    trigger: row.trigger,
    pinned: row.pinned,
    createdAt: row.createdAt.toISOString(),
    createdByUuid: row.createdByUuid,
    error: row.error ?? null,
    imageMime: row.imageMime ?? null,
    imageUrl: row.imageMime ? `/api/design/snapshots/${row.uuid}/image` : null,
  };
}

// Latest row per link (an error row counts), and latest successful pinned row per link.
export async function snapshotSummariesFor(linkUuids: string[]) {
  const latest = new Map<string, DesignSnapshotDto>();
  const pinned = new Map<string, DesignSnapshotDto>();
  if (!linkUuids.length) return { latest, pinned };
  const orderBy = { createdAt: "desc" } as const;
  const [latestRows, pinnedRows] = await Promise.all([
    prisma.designSnapshot.findMany({ where: { linkUuid: { in: linkUuids } }, orderBy, distinct: ["linkUuid"], select: META_SELECT }),
    prisma.designSnapshot.findMany({ where: { linkUuid: { in: linkUuids }, pinned: true, error: null }, orderBy, distinct: ["linkUuid"], select: META_SELECT }),
  ]);
  for (const row of latestRows) latest.set(row.linkUuid, toSnapshotDto(row));
  for (const row of pinnedRows) pinned.set(row.linkUuid, toSnapshotDto(row));
  return { latest, pinned };
}

type Prepared = { ok: true; data: { imageMime?: string; image?: Uint8Array<ArrayBuffer>; tokens?: Prisma.InputJsonValue; code?: string } } | { ok: false; message: string };

const mb = (bytes: number) => `${(bytes / MB).toFixed(1)} MB`;

// All or nothing: one oversize or malformed artifact rejects the whole snapshot.
function prepareArtifacts(artifacts: SnapshotArtifacts): Prepared {
  const data: Extract<Prepared, { ok: true }>["data"] = {};
  const { image, tokens, code } = artifacts ?? {};
  if (image) {
    if (!IMAGE_MIMES.has(image.mime) || !Buffer.isBuffer(image.bytes)) return { ok: false, message: "Snapshot image must be a PNG or SVG" };
    if (image.bytes.length > SNAPSHOT_LIMITS.image) return { ok: false, message: `Snapshot image is ${mb(image.bytes.length)}; the cap is ${mb(SNAPSHOT_LIMITS.image)}` };
    data.imageMime = image.mime;
    data.image = new Uint8Array(image.bytes);
  }
  if (tokens !== undefined && tokens !== null) {
    let size: number;
    try {
      size = Buffer.byteLength(JSON.stringify(tokens) ?? "");
    } catch {
      return { ok: false, message: "Snapshot tokens are not valid JSON" };
    }
    if (size > SNAPSHOT_LIMITS.tokens) return { ok: false, message: `Snapshot tokens are ${mb(size)}; the cap is ${mb(SNAPSHOT_LIMITS.tokens)}` };
    data.tokens = tokens as Prisma.InputJsonValue;
  }
  if (code) {
    if (typeof code.text !== "string") return { ok: false, message: "Snapshot code must be text" };
    const size = Buffer.byteLength(code.text);
    if (size > SNAPSHOT_LIMITS.code) return { ok: false, message: `Snapshot code is ${mb(size)}; the cap is ${mb(SNAPSHOT_LIMITS.code)}` };
    data.code = code.text;
  }
  return { ok: true, data };
}

async function writeErrorRow(link: LinkRow, actor: CredentialActor, trigger: SnapshotTrigger, pinned: boolean, code: DesignProviderErrorCode, message: string) {
  await prisma.designSnapshot.create({
    data: { linkUuid: link.uuid, trigger, pinned, error: `${code}: ${message}`, createdByUuid: actor.actorUuid },
    select: { uuid: true },
  });
}

// Takes one snapshot of a link. A provider failure or a rejected artifact is recorded as an error row and returned as a failure.
export async function snapshotLinkRow(
  link: LinkRow,
  actors: CredentialActor[],
  trigger: SnapshotTrigger,
  pinned: boolean,
): Promise<DesignResult<{ snapshot: DesignSnapshotDto }>> {
  const creator = actors[0];
  const fetched = await callDesignProvider({ companyUuid: link.companyUuid, providerId: link.providerId, actors }, async (provider, ctx) => {
    if (!provider.capabilities.snapshot.length) throw new DesignProviderError("unsupported", "This design provider does not support snapshots");
    return { artifacts: await provider.snapshot(ctx, refOfLink(link)) };
  });
  if (!fetched.ok) {
    await writeErrorRow(link, creator, trigger, pinned, fetched.code, fetched.message);
    return fetched;
  }
  const prepared = prepareArtifacts(fetched.artifacts);
  if (!prepared.ok) {
    await writeErrorRow(link, creator, trigger, pinned, "upstream", prepared.message);
    return { ok: false, code: "upstream", message: prepared.message };
  }
  const row = await prisma.designSnapshot.create({
    data: { linkUuid: link.uuid, trigger, pinned, createdByUuid: creator.actorUuid, ...prepared.data },
    select: META_SELECT,
  });
  return { ok: true, snapshot: toSnapshotDto(row) };
}

async function loadLink(companyUuid: string, linkUuid: string): Promise<LinkRow> {
  const link = await prisma.designLink.findFirst({ where: { uuid: linkUuid, companyUuid }, select: LINK_SELECT });
  if (!link) throw new ApiError("NOT_FOUND", "Design link not found", 404);
  return link;
}

// Manual refresh: a new unpinned snapshot with the caller's own credential.
export async function refreshLink(auth: AuthContext, linkUuid: string): Promise<DesignResult<{ snapshot: DesignSnapshotDto }>> {
  requireDesignPermission(auth, "write");
  const actor = credentialActorOf(auth);
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "editor");
  return snapshotLinkRow(link, [actor], "manual", false);
}

async function loadSnapshotForRead<S extends object>(auth: AuthContext, snapshotUuid: string, select: S) {
  requireDesignPermission(auth, "read");
  const row = await prisma.designSnapshot.findFirst({
    where: { uuid: snapshotUuid, link: { companyUuid: auth.companyUuid } },
    select: { ...select, link: { select: { projectUuid: true } } },
  });
  if (!row) throw new ApiError("NOT_FOUND", "Design snapshot not found", 404);
  await requireProjectAccess(auth, (row as unknown as { link: { projectUuid: string } }).link.projectUuid, "viewer");
  return row;
}

export interface DesignSnapshotDetail extends DesignSnapshotDto {
  tokens: unknown;
  code: string | null;
}

// Metadata plus tokens and code; the image bytes stay behind getSnapshotImage.
export async function getSnapshot(auth: AuthContext, snapshotUuid: string): Promise<DesignSnapshotDetail> {
  const row = await loadSnapshotForRead(auth, snapshotUuid, { ...META_SELECT, tokens: true, code: true });
  const meta = row as unknown as SnapshotMetaRow & { tokens: unknown; code: string | null };
  return { ...toSnapshotDto(meta), tokens: meta.tokens ?? null, code: meta.code ?? null };
}

// The only reader of `image`; called by the image route.
export async function getSnapshotImage(auth: AuthContext, snapshotUuid: string): Promise<{ mime: string; bytes: Buffer }> {
  const row = (await loadSnapshotForRead(auth, snapshotUuid, { imageMime: true, image: true })) as unknown as { imageMime: string | null; image: Uint8Array | null };
  if (!row.image || !row.imageMime) throw new ApiError("NOT_FOUND", "This snapshot has no image", 404);
  return { mime: row.imageMime, bytes: Buffer.from(row.image) };
}

export interface PinFailure { linkUuid: string; title: string | null; code: DesignProviderErrorCode; message: string }

// Pins a snapshot of every link on the proposal. Uses the acting actor's credential, then the proposal author's,
// so a reviewer without a design token still pins what the author linked. Never throws for a provider or row failure.
export async function pinForProposal(
  proposalUuid: string,
  trigger: Exclude<SnapshotTrigger, "manual">,
  actor?: CredentialActor,
): Promise<{ pinned: number; failed: number }> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid },
    select: { uuid: true, companyUuid: true, projectUuid: true, createdByUuid: true, createdByType: true },
  });
  if (!proposal) return { pinned: 0, failed: 0 };
  const links = await prisma.designLink.findMany({
    where: { companyUuid: proposal.companyUuid, proposalUuid },
    orderBy: { createdAt: "asc" },
    select: LINK_SELECT,
  });
  if (!links.length) return { pinned: 0, failed: 0 };

  const author: CredentialActor | undefined =
    proposal.createdByType === "user" || proposal.createdByType === "agent" ? { actorType: proposal.createdByType, actorUuid: proposal.createdByUuid } : undefined;
  const actors = [actor, author].filter((a): a is CredentialActor => !!a)
    .filter((a, i, all) => all.findIndex((b) => b.actorType === a.actorType && b.actorUuid === a.actorUuid) === i);
  if (!actors.length) return { pinned: 0, failed: links.length };

  const failures: PinFailure[] = [];
  for (const link of links) {
    let failure: DesignFailure | null = null;
    try {
      const result = await snapshotLinkRow(link, actors, trigger, true);
      if (!result.ok) failure = result;
    } catch (err) {
      log.error({ err, linkUuid: link.uuid }, "Design snapshot could not be saved");
      failure = { ok: false, code: "upstream", message: "Snapshot could not be saved" };
    }
    if (failure) failures.push({ linkUuid: link.uuid, title: link.title, code: failure.code, message: failure.message });
  }

  if (failures.length) {
    const by = actors[0];
    try {
      await createActivity({
        companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, targetType: "proposal", targetUuid: proposal.uuid,
        actorType: by.actorType, actorUuid: by.actorUuid, action: "design_snapshot_failed", value: { trigger, failures },
      });
    } catch (err) {
      log.error({ err, proposalUuid }, "Design snapshot failure activity could not be recorded");
    }
  }
  return { pinned: links.length - failures.length, failed: failures.length };
}

// Fire-and-forget for the proposal flow: runs after the commit and never throws or rejects, so a design-tool outage
// cannot change the submit or approve outcome. `actor` may carry any actor type; only users and agents hold credentials.
export function pinForProposalInBackground(
  proposalUuid: string,
  trigger: Exclude<SnapshotTrigger, "manual">,
  actor?: { actorType?: string; actorUuid: string },
): void {
  const type = actor?.actorType;
  const credentialActor: CredentialActor | undefined = actor && (type === "user" || type === "agent") ? { actorType: type, actorUuid: actor.actorUuid } : undefined;
  void pinForProposal(proposalUuid, trigger, credentialActor).catch((err) => {
    log.error({ err, proposalUuid, trigger }, "Pinning design snapshots failed");
  });
}
