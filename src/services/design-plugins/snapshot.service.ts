import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { createActivity } from "@/services/activity.service";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import { credentialActorOf } from "./credential.service";
import type { CredentialActor } from "./credential-cleanup";
import { cleanTitle, LINK_SELECT, loadLink, refOfLink, type LinkRow } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { getDesignProvider } from "./registry";
import { callDesignProvider, DESIGN_RENDER_INTERACTIVE_TIMEOUT_MS, DESIGN_RENDER_PIN_TIMEOUT_MS } from "./provider-call";
import { DesignProviderError, type DesignFailure, type DesignProviderErrorCode, type DesignResult, type SnapshotArtifacts, type SnapshotBatch } from "./provider";

const log = logger.child({ module: "design-plugins" });

const MB = 1024 * 1024;
export const SNAPSHOT_LIMITS = { image: 5 * MB, tokens: MB, code: MB } as const;
const IMAGE_MIMES: ReadonlySet<string> = new Set(["image/png", "image/svg+xml"]);

// `proposal_approve` rows are copies that an approval makes of the pictures it approves. `approval_check` rows are
// pictures that a check before an approval drew, never pinned.
export type SnapshotTrigger = "manual" | "proposal_submit" | "proposal_approve" | "approval_check";

// Metadata only: never selects `image`, `tokens` or `code`.
const META_SELECT = {
  uuid: true, linkUuid: true, trigger: true, pinned: true, imageMime: true, imageReduced: true, error: true, createdByUuid: true,
  createdAt: true, sourceRevision: true, sourceSavedAt: true,
} as const;

interface SnapshotMetaRow {
  uuid: string;
  linkUuid: string;
  trigger: string;
  pinned: boolean;
  imageMime: string | null;
  imageReduced: boolean;
  error: string | null;
  createdByUuid: string;
  createdAt: Date;
  sourceRevision: string | null;
  sourceSavedAt: Date | null;
}

export interface DesignSnapshotDto {
  uuid: string;
  linkUuid: string;
  trigger: string;
  pinned: boolean;
  createdAt: string;
  sourceRevision: string | null;
  sourceSavedAt: string | null;
  createdByUuid: string;
  error: string | null;
  imageMime: string | null;
  // Relative REST path of the image bytes; null when the snapshot has no image.
  imageUrl: string | null;
  // The stored image is smaller than the design, because the design was over a size limit.
  imageReduced: boolean;
}

export function toSnapshotDto(row: SnapshotMetaRow): DesignSnapshotDto {
  return {
    uuid: row.uuid,
    linkUuid: row.linkUuid,
    trigger: row.trigger,
    pinned: row.pinned,
    createdAt: row.createdAt.toISOString(),
    sourceRevision: row.sourceRevision ?? null,
    sourceSavedAt: row.sourceSavedAt?.toISOString() ?? null,
    createdByUuid: row.createdByUuid,
    error: row.error ?? null,
    imageMime: row.imageMime ?? null,
    imageUrl: row.imageMime ? `/api/design/snapshots/${row.uuid}/image` : null,
    imageReduced: row.imageReduced === true,
  };
}

// Latest row per link (an error row counts), and latest successful pinned row per link.
// The database picks each row and returns at most one uuid per link. Prisma's own `distinct` reads every snapshot of the links and
// picks in memory, and a DISTINCT ON query sorts them all. The latest pick is one probe of the (linkUuid, createdAt) index
// per link, so it does not grow with a link's snapshot history. The pinned pick has no index of its own: the database may
// read all of a link's snapshots to find its newest successful pin.
export async function snapshotSummariesFor(linkUuids: string[]) {
  const latest = new Map<string, DesignSnapshotDto>();
  const pinned = new Map<string, DesignSnapshotDto>();
  if (!linkUuids.length) return { latest, pinned };
  const [latestOnes, pinnedOnes] = await Promise.all([
    prisma.$queryRaw<{ uuid: string }[]>`SELECT s."uuid" FROM unnest(${linkUuids}::text[]) AS l(u) CROSS JOIN LATERAL (SELECT "uuid" FROM "DesignSnapshot" WHERE "linkUuid" = l.u ORDER BY "createdAt" DESC LIMIT 1) s`,
    prisma.$queryRaw<{ uuid: string }[]>`SELECT s."uuid" FROM unnest(${linkUuids}::text[]) AS l(u) CROSS JOIN LATERAL (SELECT "uuid" FROM "DesignSnapshot" WHERE "linkUuid" = l.u AND "pinned" AND "error" IS NULL ORDER BY "createdAt" DESC LIMIT 1) s`,
  ]);
  const isLatest = new Set(latestOnes.map((row) => row.uuid));
  const isPinned = new Set(pinnedOnes.map((row) => row.uuid));
  const rows = await prisma.designSnapshot.findMany({ where: { uuid: { in: [...new Set([...isLatest, ...isPinned])] } }, select: META_SELECT });
  for (const row of rows) {
    const dto = toSnapshotDto(row);
    if (isLatest.has(row.uuid)) latest.set(row.linkUuid, dto);
    if (isPinned.has(row.uuid)) pinned.set(row.linkUuid, dto);
  }
  return { latest, pinned };
}

type Prepared = { ok: true; data: { imageMime?: string; image?: Uint8Array<ArrayBuffer>; imageReduced?: boolean; tokens?: Prisma.InputJsonValue; code?: string } } | { ok: false; message: string };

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
    if (image.reduced === true) data.imageReduced = true;
  }
  if (tokens !== undefined && tokens !== null) {
    let size: number;
    try {
      const json = JSON.stringify(tokens);
      if (json === undefined) throw new Error("not JSON");
      size = Buffer.byteLength(json);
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

const LINK_REMOVED = "The design link was removed";

/** What the proposal must still look like when the picture is stored, or it is not pinned. False for a capture by hand. */
type Pin = false | Prisma.ProposalWhereInput;

// Inserts under the link's row lock; null when an unlink won the race (the snapshot would be an orphan).
// `title` is the design's current name when the provider reports one; the link follows it.
async function insertSnapshot<S extends Prisma.DesignSnapshotSelect>(link: LinkRow, { pin, ...data }: Omit<Prisma.DesignSnapshotUncheckedCreateInput, "linkUuid" | "pinned"> & { pin: Pin }, select: S, title?: string | null) {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<unknown[]>`SELECT "uuid" FROM "DesignLink" WHERE "uuid" = ${link.uuid} FOR UPDATE`;
    if (!locked.length) return null;
    // Read under the link lock that unpinForProposalInTx takes too: a capture that ends after a revoke is stored unpinned.
    const pinned = pin && await tx.proposal.count({ where: { ...pin, companyUuid: link.companyUuid } }) > 0;
    if (title && title !== link.title) await tx.designLink.update({ where: { uuid: link.uuid }, data: { title }, select: { uuid: true } });
    return tx.designSnapshot.create({ data: { linkUuid: link.uuid, ...data, pinned }, select });
  });
}

// A failed bookkeeping write must not hide the provider failure it records.
async function writeErrorRow(link: LinkRow, createdBy: CredentialActor, trigger: SnapshotTrigger, pin: Pin, code: DesignProviderErrorCode, message: string) {
  try {
    await insertSnapshot(link, { trigger, pin, error: `${code}: ${message}`, createdByUuid: createdBy.actorUuid }, { uuid: true });
  } catch (err) {
    log.error({ err, linkUuid: link.uuid }, "Design snapshot error row could not be saved");
  }
}

type Capture = DesignResult<{ artifacts: SnapshotArtifacts }>;

// A provider failure or a rejected artifact is returned as a failure. It is also recorded on the link, where the
// design card shows it as a failed snapshot, unless `recordFailure` is false.
export async function saveCapture(
  link: LinkRow,
  fetched: Capture,
  createdBy: CredentialActor,
  trigger: SnapshotTrigger,
  pin: Pin,
  recordFailure = true,
): Promise<DesignResult<{ snapshot: DesignSnapshotDto }>> {
  if (!fetched.ok) {
    if (recordFailure) await writeErrorRow(link, createdBy, trigger, pin, fetched.code, fetched.message);
    return fetched;
  }
  const prepared = prepareArtifacts(fetched.artifacts);
  if (!prepared.ok) {
    if (recordFailure) await writeErrorRow(link, createdBy, trigger, pin, "upstream", prepared.message);
    return { ok: false, code: "upstream", message: prepared.message };
  }
  const source = fetched.artifacts?.source;
  const savedAt = source?.savedAt;
  const row = await insertSnapshot(link, {
    trigger, pin, createdByUuid: createdBy.actorUuid, ...prepared.data,
    sourceRevision: source?.revision ?? null,
    sourceSavedAt: savedAt instanceof Date && Number.isFinite(savedAt.getTime()) ? savedAt : null,
  }, META_SELECT, cleanTitle(fetched.artifacts?.title));
  if (!row) return { ok: false, code: "not_found", message: LINK_REMOVED };
  return { ok: true, snapshot: toSnapshotDto(row) };
}

// Manual refresh: a new unpinned snapshot with the caller's own credential.
export async function refreshLink(auth: AuthContext, linkUuid: string, opts: { requireCredential?: boolean } = {}): Promise<DesignResult<{ snapshot: DesignSnapshotDto }>> {
  requireDesignPermission(auth, "write");
  const actor = credentialActorOf(auth);
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "editor");
  if (link.proposalUuid && auth.type === "agent" && !(auth as AgentAuthContext).permissions.includes("document:write")) {
    throw new ApiError("FORBIDDEN", "Missing permission: document:write", 403);
  }
  const fetched = await callDesignProvider({
    companyUuid: link.companyUuid, providerId: link.providerId, actors: [actor], requireCredential: opts.requireCredential,
    timeoutMs: DESIGN_RENDER_INTERACTIVE_TIMEOUT_MS,
  }, async (provider, ctx) => {
    if (!provider.capabilities.snapshot.length) throw new DesignProviderError("unsupported", "This design provider does not support snapshots");
    return { artifacts: await provider.snapshot(ctx, refOfLink(link)) };
  });
  return saveCapture(link, fetched, actor, "manual", false);
}

// Metadata-only lookup plus the read checks; bytes, tokens and code are loaded only after access is confirmed.
async function authorizeSnapshotRead(auth: AuthContext, snapshotUuid: string) {
  requireDesignPermission(auth, "read");
  const row = await prisma.designSnapshot.findFirst({
    where: { uuid: snapshotUuid, link: { companyUuid: auth.companyUuid } },
    select: { ...META_SELECT, link: { select: { projectUuid: true } } },
  });
  if (!row) throw new ApiError("NOT_FOUND", "Design snapshot not found", 404);
  await requireProjectAccess(auth, row.link.projectUuid, "viewer");
  return row;
}

export interface DesignSnapshotDetail extends DesignSnapshotDto {
  tokens: unknown;
  code: string | null;
}

// Metadata plus tokens and code; the image bytes stay behind getSnapshotImage.
export async function getSnapshot(auth: AuthContext, snapshotUuid: string): Promise<DesignSnapshotDetail> {
  const meta = await authorizeSnapshotRead(auth, snapshotUuid);
  const body = await prisma.designSnapshot.findFirst({ where: { uuid: snapshotUuid }, select: { tokens: true, code: true } });
  return { ...toSnapshotDto(meta), tokens: body?.tokens ?? null, code: body?.code ?? null };
}

// The only reader of `image`; called by the image route.
export async function getSnapshotImage(auth: AuthContext, snapshotUuid: string): Promise<{ mime: string; bytes: Buffer }> {
  const meta = await authorizeSnapshotRead(auth, snapshotUuid);
  const row = meta.imageMime ? await prisma.designSnapshot.findFirst({ where: { uuid: snapshotUuid }, select: { image: true } }) : null;
  if (!row?.image || !meta.imageMime) throw new ApiError("NOT_FOUND", "This snapshot has no image", 404);
  return { mime: meta.imageMime, bytes: Buffer.from(row.image.buffer, row.image.byteOffset, row.image.byteLength) };
}

export interface PinFailure { linkUuid: string; title: string | null; code: DesignProviderErrorCode; message: string }

export const PIN_CONCURRENCY = 4;

// Runs `work` over `items` with at most `limit` in flight.
export async function forEachLimited<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

// Keep the same creator in a batch so the provider only sees the credential each link is entitled to use.
export function pinGroups(links: LinkRow[]): LinkRow[][] {
  const groups = new Map<string, LinkRow[]>();
  const work: LinkRow[][] = [];
  for (const link of links) {
    const batch = getDesignProvider(link.providerId)?.snapshotBatch;
    if (!batch) {
      work.push([link]);
      continue;
    }
    const key = JSON.stringify([link.providerId, link.createdByUuid, batch.groupKey(refOfLink(link))]);
    const group = groups.get(key);
    if (group) group.push(link);
    else {
      const next = [link];
      groups.set(key, next);
      work.push(next);
    }
  }
  return work;
}

/** Whose credential reads a link's design: its creator's, a person or an agent. */
export function creatorActors(link: LinkRow): CredentialActor[] {
  return [{ actorType: "user", actorUuid: link.createdByUuid }, { actorType: "agent", actorUuid: link.createdByUuid }];
}

export async function capturePinGroup(links: LinkRow[]): Promise<DesignResult<{ batch: SnapshotBatch }>> {
  const [link] = links;
  return callDesignProvider({
    companyUuid: link.companyUuid, providerId: link.providerId, actors: creatorActors(link),
    timeoutMs: DESIGN_RENDER_PIN_TIMEOUT_MS,
  }, async (provider, ctx) => {
    if (links.length > 1) {
      if (!provider.snapshotBatch) throw new DesignProviderError("unsupported", "This design provider does not support batch snapshots");
      return { batch: await provider.snapshotBatch.capture(ctx, links.map(refOfLink)) };
    }
    const artifacts = await provider.snapshot(ctx, refOfLink(link));
    return { batch: { read: async () => ({ ok: true, artifacts }), dispose: async () => {} } };
  });
}

/** Records the designs that got no picture at a submission or an approval. Never throws. */
export async function recordPinFailures(
  proposal: { uuid: string; companyUuid: string; projectUuid: string },
  by: CredentialActor,
  trigger: "proposal_submit" | "proposal_approve",
  failures: PinFailure[],
): Promise<void> {
  if (!failures.length) return;
  try {
    await createActivity({
      companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, targetType: "proposal", targetUuid: proposal.uuid,
      actorType: by.actorType, actorUuid: by.actorUuid, action: "design_snapshot_failed", value: { trigger, failures },
    });
  } catch (err) {
    log.error({ err, proposalUuid: proposal.uuid }, "Design snapshot failure activity could not be recorded");
  }
}

// Captures every link of a submitted proposal with its creator's credential only; `actor` is attribution. Pins only while
// the submission still holds. Never throws on a provider or row failure. An approval takes no picture of its own: it
// approves the ones its check found (design-check.service).
export async function pinForProposal(
  proposalUuid: string,
  actor?: CredentialActor,
): Promise<{ pinned: number; failed: number }> {
  const trigger = "proposal_submit";
  const status = "pending";
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, status },
    select: { uuid: true, companyUuid: true, projectUuid: true, createdByUuid: true, createdByType: true, reviewedAt: true },
  });
  if (!proposal) return { pinned: 0, failed: 0 };
  const candidates = await prisma.designLink.findMany({
    where: { companyUuid: proposal.companyUuid, proposalUuid },
    orderBy: { createdAt: "asc" },
    select: LINK_SELECT,
  });
  // Preview-only providers have nothing to pin. Keep unknown providers visible as failures.
  const links = candidates.filter(link => getDesignProvider(link.providerId)?.capabilities.snapshot.length !== 0);
  if (!links.length) return { pinned: 0, failed: 0 };

  const by: CredentialActor = actor ?? { actorType: proposal.createdByType === "user" ? "user" : "agent", actorUuid: proposal.createdByUuid };
  // Every review decision and revoke sets reviewedAt, so it tells this submission from a later one.
  const pin: Pin = { uuid: proposalUuid, status, reviewedAt: proposal.reviewedAt };
  const failures: PinFailure[] = [];
  let pinned = 0;
  await forEachLimited(pinGroups(links), PIN_CONCURRENCY, async group => {
    let fetched: DesignResult<{ batch: SnapshotBatch }>;
    try {
      fetched = await capturePinGroup(group);
    } catch (err) {
      log.error({ err, linkUuid: group[0].uuid }, "Design snapshots could not be captured");
      fetched = { ok: false, code: "upstream", message: "Snapshot could not be captured" };
    }
    try {
      for (const [index, link] of group.entries()) {
        let failure: DesignFailure | null = null;
        try {
          const capture = fetched.ok ? await fetched.batch.read(index) : fetched;
          const result = await saveCapture(link, capture, by, trigger, pin);
          if (result.ok) pinned += Number(result.snapshot.pinned);
          else if (result.message !== LINK_REMOVED) failure = result;
        } catch (err) {
          log.error({ err, linkUuid: link.uuid }, "Design snapshot could not be saved");
          failure = { ok: false, code: "upstream", message: "Snapshot could not be saved" };
        }
        if (failure) failures.push({ linkUuid: link.uuid, title: link.title, code: failure.code, message: failure.message });
      }
    } finally {
      if (fetched.ok) await fetched.batch.dispose().catch(() => {
        log.warn({ linkUuid: group[0].uuid }, "Could not clean up design snapshot batch");
      });
    }
  });

  failures.sort((a, b) => links.findIndex((l) => l.uuid === a.linkUuid) - links.findIndex((l) => l.uuid === b.linkUuid));
  await recordPinFailures(proposal, by, trigger, failures);
  return { pinned, failed: failures.length };
}

/** For a revoke: the proposal's designs have no approved picture any more. The pictures themselves are kept. */
export async function unpinForProposalInTx(tx: Pick<ExtendedTransactionClient, "$queryRaw" | "designSnapshot">, companyUuid: string, proposalUuid: string): Promise<void> {
  await tx.$queryRaw`SELECT "uuid" FROM "DesignLink" WHERE "companyUuid" = ${companyUuid} AND "proposalUuid" = ${proposalUuid} ORDER BY "uuid" FOR UPDATE`;
  await tx.designSnapshot.updateMany({ where: { pinned: true, link: { companyUuid, proposalUuid } }, data: { pinned: false } });
}

// Fire-and-forget for a submission: runs after the commit and never throws or rejects, so a design-tool outage
// cannot change the outcome. `actor` may carry any actor type; only users and agents hold credentials.
export function pinForProposalInBackground(
  proposalUuid: string,
  actor?: { actorType?: string; actorUuid: string },
): void {
  const type = actor?.actorType;
  const credentialActor: CredentialActor | undefined = actor && (type === "user" || type === "agent") ? { actorType: type, actorUuid: actor.actorUuid } : undefined;
  void pinForProposal(proposalUuid, credentialActor).catch((err) => {
    log.error({ err, proposalUuid }, "Pinning design snapshots failed");
  });
}
