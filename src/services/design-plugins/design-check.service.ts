import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError } from "@/lib/api-handler";
import { DESIGN_RESULTS_TO_CONFIRM } from "@/lib/design-check-counts";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { requireEntityAccess } from "@/services/project-access.service";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import { credentialActorOf } from "./credential.service";
import type { CredentialActor } from "./credential-cleanup";
import { LINK_SELECT, refOfLink, type LinkRow } from "./link-row";
import { hasDesignPermission, requireDesignPermission } from "./permissions";
import type { DesignProviderErrorCode, DesignResult, SnapshotBatch } from "./provider";
import { callDesignProvider } from "./provider-call";
import { getDesignProvider } from "./registry";
import {
  capturePinGroup, creatorActors, forEachLimited, PIN_CONCURRENCY, pinGroups, recordPinFailures, saveCapture, type PinFailure,
} from "./snapshot.service";

const log = logger.child({ module: "design-plugins" });

// In the order that decides: the first result that fits a design is its result.
export const DESIGN_CHECK_RESULTS = ["removed", "missing", "added", "changed", "no_submitted_picture", "unchecked", "same"] as const;
export type DesignCheckResult = (typeof DESIGN_CHECK_RESULTS)[number];

const NEEDS_CONFIRMATION: ReadonlySet<DesignCheckResult> = new Set(DESIGN_RESULTS_TO_CONFIRM);

/**
 * How long a check waits: for the saved versions of all files together, and for everything. A drawing that
 * needs longer goes on and stores its pictures, so the next check finds them.
 */
export const designCheckLimits = { revisionMs: 5_000, waitMs: 60_000 };

export interface DesignCheckPicture {
  snapshotUuid: string;
  // Relative REST path of the image bytes; null when the snapshot has no image.
  imageUrl: string | null;
  savedAt: string | null;
}

export interface CheckedDesign {
  linkUuid: string;
  title: string | null;
  kind: string;
  /** The name of the design tool, as the design cards show it. Null for a design that was removed and whose tool was not stored. */
  providerName: string | null;
  result: DesignCheckResult;
  /** False when the design tool gave no answer for this design. `failure` then has its error code. */
  checked: boolean;
  failure: DesignProviderErrorCode | null;
  /** The picture from the submission, and the one that an approval now would approve. */
  submitted: DesignCheckPicture | null;
  current: DesignCheckPicture | null;
  /** Only in a refused approval that named the pictures it was shown: this design differs from what was named. */
  changedSinceShown?: boolean;
}

export interface DesignCheck {
  needsConfirmation: boolean;
  /** When the proposal was submitted. Null for a proposal that was submitted before this time was stored. */
  submittedAt: string | null;
  designs: CheckedDesign[];
}

/** What a caller without design:read gets of a refusal: no snapshot IDs and no addresses. */
export type DesignCheckSummary = Omit<DesignCheck, "designs"> & { designs: Omit<CheckedDesign, "submitted" | "current">[] };

/** The designs an approver was shown, and whether they confirmed the ones that need it. */
export interface ShownDesigns {
  seen: { linkUuid: string; snapshotUuid: string | null; result: string }[];
  confirmed: boolean;
}

const seenDesignSchema = z.object({
  linkUuid: z.string().uuid(),
  snapshotUuid: z.string().uuid().nullable(),
  result: z.string().max(40),
});
/** `designs` of an approval. A proposal holds at most 50 links, and a check can list as many removed ones. */
export const shownDesignsSchema = z.object({ seen: z.array(seenDesignSchema).max(200), confirmed: z.boolean() });

const CHANGED_MESSAGE = "A linked design changed after this proposal was submitted, or after it was shown. Look at the designs in the details, then approve again and confirm them";
const CANNOT_CONFIRM_MESSAGE = "A linked design changed after this proposal was submitted and needs a confirmation. Confirming a design needs the design:read permission, so this caller cannot approve the proposal: a person, or an agent with design:read, has to approve it";

/** An approval refused because a design needs a confirmation, or differs from what the approver was shown. */
export class DesignChangedError extends ApiError {
  constructor(public readonly check: DesignCheck | DesignCheckSummary, message = CHANGED_MESSAGE) {
    super("DESIGN_CHANGED", message, 409, check);
    this.name = "DesignChangedError";
  }
}

// A type, not an interface: it is stored as JSON.
type SubmittedDesign = { linkUuid: string; title: string | null; kind: string; providerId: string | null };

/** What a submission stores in `submittedDesigns`. The tool is stored to name it for a design that is removed later. */
export function submittedDesignsFor(links: { uuid: string; title: string | null; kind: string; providerId: string }[]): SubmittedDesign[] {
  return links.map(({ uuid, title, kind, providerId }) => ({ linkUuid: uuid, title, kind, providerId }));
}

// As the design cards name a tool: its display name, or its ID when the tool is no longer registered.
const providerNameOf = (providerId: string | null) => providerId === null ? null : getDesignProvider(providerId)?.displayName ?? providerId;

/** Null for a proposal that was submitted before its links were stored: nothing can count as added or removed. */
function submittedDesignsOf(value: unknown): SubmittedDesign[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((entry: { linkUuid?: unknown; title?: unknown; kind?: unknown; providerId?: unknown } | null) => typeof entry?.linkUuid === "string" ? [{
    linkUuid: entry.linkUuid,
    title: typeof entry.title === "string" ? entry.title : null,
    kind: typeof entry.kind === "string" ? entry.kind : "file",
    providerId: typeof entry.providerId === "string" ? entry.providerId : null,
  }] : []);
}

interface CheckedProposal {
  uuid: string;
  companyUuid: string;
  status: string;
  submittedAt: Date | null;
  submittedDesigns: unknown;
}

const submittedAtOf = (proposal: CheckedProposal) => proposal.submittedAt?.toISOString() ?? null;

interface Failure { code: DesignProviderErrorCode; message: string }

interface CheckOutcome {
  check: DesignCheck;
  /** Every link the proposal had when it was checked, also those of a provider that takes no pictures. */
  linkUuids: string[];
  /** The linked designs that can have a picture: the snapshot an approval would approve, or why there is none. */
  pictures: { link: LinkRow; snapshotUuid: string | null; failure: Failure | null }[];
}

type RevisionAnswer =
  | { kind: "revision"; revision: string }
  | { kind: "nothing_saved" }
  // The provider cannot tell its saved version, so the picture is drawn each time.
  | { kind: "draw" }
  | { kind: "failure"; failure: Failure };

// One small request per file and link creator. A database error is thrown, a provider failure is an answer.
async function askRevision(group: LinkRow[]): Promise<RevisionAnswer> {
  const [link] = group;
  const provider = getDesignProvider(link.providerId);
  // Not `not_found`: that code is for a design that its own tool no longer has.
  if (!provider) return { kind: "failure", failure: { code: "unsupported", message: "Unknown design provider" } };
  if (!provider.currentRevision) return { kind: "draw" };
  const asked = await callDesignProvider({
    companyUuid: link.companyUuid, providerId: link.providerId, actors: creatorActors(link), timeoutMs: designCheckLimits.revisionMs,
  }, async (called, ctx) => ({ revision: await called.currentRevision!(ctx, refOfLink(link)) }));
  if (!asked.ok) return { kind: "failure", failure: { code: asked.code, message: asked.message } };
  if (asked.revision === null) return { kind: "nothing_saved" };
  if (typeof asked.revision !== "string") return { kind: "failure", failure: { code: "upstream", message: "The design provider returned an unusable revision" } };
  return { kind: "revision", revision: asked.revision };
}

type Drawn = { snapshotUuid: string } | { failure: Failure };

// Draws the links of one file and link creator and stores the pictures, unpinned. Never with another creator's
// credential: a picture drawn with one person's token must not reach the link of someone who cannot open that file.
async function drawGroup(links: LinkRow[], by: CredentialActor): Promise<Map<string, Drawn>> {
  const drawn = new Map<string, Drawn>();
  const fetched: DesignResult<{ batch: SnapshotBatch }> = await capturePinGroup(links);
  try {
    for (const [index, link] of links.entries()) {
      let capture: Awaited<ReturnType<SnapshotBatch["read"]>>;
      try {
        capture = fetched.ok ? await fetched.batch.read(index) : fetched;
      } catch (err) {
        log.error({ err, linkUuid: link.uuid }, "Design snapshot could not be read");
        capture = { ok: false, code: "upstream", message: "Snapshot could not be read" };
      }
      // A failure writes no error row: the design card would show it as a failed snapshot.
      const saved = await saveCapture(link, capture, by, "approval_check", false, false);
      if (saved.ok) {
        drawn.set(link.uuid, { snapshotUuid: saved.snapshot.uuid });
        continue;
      }
      log.warn({ linkUuid: link.uuid, code: saved.code }, "A design could not be drawn for the check before an approval");
      // The link itself was removed meanwhile. That is not the design tool saying that the design is gone.
      const removed = capture.ok && saved.code === "not_found";
      drawn.set(link.uuid, { failure: { code: removed ? "upstream" : saved.code, message: saved.message } });
    }
  } finally {
    if (fetched.ok) await fetched.batch.dispose().catch(() => {
      log.warn({ linkUuid: links[0].uuid }, "Could not clean up design snapshot batch");
    });
  }
  return drawn;
}

// On globalThis because Next bundles can load this module more than once (see the registry).
const shared = globalThis as typeof globalThis & { chorusDesignCheckDrawings?: Map<string, Promise<Map<string, Drawn>>> };
const drawings = shared.chorusDesignCheckDrawings ??= new Map();

// Two checks at the same time share the drawing of the same links at the same saved version. A link belongs to one
// proposal and has one creator, so the key never joins two proposals or two creators. Without a saved version
// nothing is shared: a drawing that is already running can be older than a save that this check has to see.
function drawShared(links: LinkRow[], revision: string | null, by: CredentialActor): Promise<Map<string, Drawn>> {
  if (revision === null) return drawGroup(links, by);
  const key = JSON.stringify([revision, links.map((link) => link.uuid).sort()]);
  let drawing = drawings.get(key);
  if (!drawing) {
    drawing = drawGroup(links, by).finally(() => drawings.delete(key));
    drawings.set(key, drawing);
  }
  return drawing;
}

interface PictureRow {
  linkUuid: string;
  currentUuid: string | null;
  currentMime: string | null;
  currentSavedAt: Date | null;
  submittedUuid: string | null;
  submittedMime: string | null;
  submittedSavedAt: Date | null;
  equal: boolean | null;
  savedLater: boolean | null;
}

const pictureOf = (uuid: string | null, mime: string | null, savedAt: Date | null): DesignCheckPicture | null => uuid ? {
  snapshotUuid: uuid,
  imageUrl: mime ? `/api/design/snapshots/${uuid}/image` : null,
  savedAt: savedAt?.toISOString() ?? null,
} : null;

/**
 * Compares each linked design with its picture from the submission. Reads the links and the saved versions itself,
 * so two checks never share an answer. Changes nothing on the proposal.
 */
async function runDesignCheck(proposal: CheckedProposal, by: CredentialActor): Promise<CheckOutcome> {
  const deadline = Date.now() + designCheckLimits.waitMs;
  const links = await prisma.designLink.findMany({
    where: { companyUuid: proposal.companyUuid, proposalUuid: proposal.uuid },
    orderBy: { createdAt: "asc" },
    select: LINK_SELECT,
  });
  const linkUuids = links.map((link) => link.uuid);
  const atSubmission = submittedDesignsOf(proposal.submittedDesigns);
  const submittedLinks = atSubmission && new Set(atSubmission.map((design) => design.linkUuid));
  const isAdded = (link: LinkRow) => !!submittedLinks && !submittedLinks.has(link.uuid);
  const removed = (atSubmission ?? []).filter((design) => !linkUuids.includes(design.linkUuid));
  // Preview-only providers have no pictures to compare. An unknown provider stays, as a failure.
  const takesPictures = (link: LinkRow) => getDesignProvider(link.providerId)?.capabilities.snapshot.length !== 0;
  const drawable = links.filter(takesPictures);
  if (!drawable.length && !removed.length && !links.some(isAdded)) {
    return { check: { needsConfirmation: false, submittedAt: submittedAtOf(proposal), designs: [] }, linkUuids, pictures: [] };
  }

  // The saved version of every file, all at the same time.
  const groups = pinGroups(drawable);
  const answers = await Promise.all(groups.map(askRevision));

  // The picture of that version, if one is stored. Never a `proposal_approve` row: that can be the copy of another
  // approval that is running or has failed.
  const answered = new Map<string, string>();
  const failed = new Map<string, Failure>();
  const atRevision = groups.flatMap((group, index) => {
    const answer = answers[index];
    return answer.kind === "revision" ? group.map((link) => ({ link: link.uuid, revision: answer.revision })) : [];
  });
  if (atRevision.length) {
    const stored = await prisma.$queryRaw<{ linkUuid: string; uuid: string }[]>`SELECT l.u AS "linkUuid", s."uuid"
      FROM unnest(${atRevision.map((row) => row.link)}::text[], ${atRevision.map((row) => row.revision)}::text[]) AS l(u, r)
      CROSS JOIN LATERAL (
        SELECT "uuid" FROM "DesignSnapshot"
        WHERE "linkUuid" = l.u AND "error" IS NULL AND "trigger" <> 'proposal_approve' AND "sourceRevision" = l.r
        ORDER BY "createdAt" DESC LIMIT 1
      ) s`;
    for (const row of stored) answered.set(row.linkUuid, row.uuid);
  }

  // Everything else is drawn, in the groups and with the concurrency of a submission.
  const work: { links: LinkRow[]; revision: string | null }[] = [];
  groups.forEach((group, index) => {
    const answer = answers[index];
    if (answer.kind === "failure") for (const link of group) failed.set(link.uuid, answer.failure);
    if (answer.kind !== "revision" && answer.kind !== "draw") return;
    const open = group.filter((link) => !answered.has(link.uuid));
    if (open.length) work.push({ links: open, revision: answer.kind === "revision" ? answer.revision : null });
  });
  if (work.length) {
    const results = new Map<string, Drawn>();
    let waiting = true;
    const drawing = forEachLimited(work, PIN_CONCURRENCY, async ({ links: open, revision }) => {
      for (const [linkUuid, drawn] of await drawShared(open, revision, by)) results.set(linkUuid, drawn);
    });
    // After the wait, nobody is left to hear of an error.
    drawing.catch((err: unknown) => {
      if (!waiting) log.error({ err, proposalUuid: proposal.uuid }, "A design drawing failed after its check had ended");
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); });
    try {
      await Promise.race([drawing, late]);
    } finally {
      clearTimeout(timer);
      waiting = false;
    }
    // Read once: a drawing that ends later must not change this check's answer.
    for (const link of work.flatMap((group) => group.links)) {
      const drawn = results.get(link.uuid);
      if (!drawn) failed.set(link.uuid, { code: "timeout", message: "Design provider timed out" });
      else if ("snapshotUuid" in drawn) answered.set(link.uuid, drawn.snapshotUuid);
      else failed.set(link.uuid, drawn.failure);
    }
  }

  // Without an answer, the current picture is the newest stored one, by the time its design was saved: a drawing of
  // an older version can be stored after one of a newer version. A picture without a save time counts as saved when
  // it was stored, so that it does not lose against every older picture that has one.
  // The submitted picture is the pinned one of this submission, and only if its design was not saved after the
  // submission: it is drawn seconds later, so it can already hold a later edit. The design tool gives full seconds.
  // The pictures are compared here, in the database, so their bytes are not loaded.
  const submittedAt = proposal.submittedAt?.getTime() ?? null;
  const drawableUuids = drawable.map((link) => link.uuid);
  const rows = drawableUuids.length ? await prisma.$queryRaw<PictureRow[]>`WITH plan AS (
      SELECT timestamp 'epoch' + ${submittedAt}::bigint * interval '1 millisecond' AS at
    )
    SELECT l.u AS "linkUuid",
      c."uuid" AS "currentUuid", c."imageMime" AS "currentMime", c."sourceSavedAt" AS "currentSavedAt",
      s."uuid" AS "submittedUuid", s."imageMime" AS "submittedMime", s."sourceSavedAt" AS "submittedSavedAt",
      (s."imageMime" IS NOT DISTINCT FROM c."imageMime" AND s."image" IS NOT DISTINCT FROM c."image") AS "equal",
      (c."sourceSavedAt" IS NULL OR date_trunc('second', c."sourceSavedAt") > date_trunc('second', plan.at)) AS "savedLater"
    FROM plan CROSS JOIN unnest(${drawableUuids}::text[], ${drawableUuids.map((uuid) => answered.get(uuid) ?? "")}::text[]) AS l(u, a)
    LEFT JOIN LATERAL (
      SELECT d."uuid", d."imageMime", d."image", d."sourceSavedAt" FROM "DesignSnapshot" d
      WHERE d."linkUuid" = l.u AND d."error" IS NULL AND d."trigger" <> 'proposal_approve' AND (l.a = '' OR d."uuid" = l.a)
      ORDER BY COALESCE(d."sourceSavedAt", d."createdAt") DESC, d."createdAt" DESC LIMIT 1
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT n."uuid", n."imageMime", n."image", n."sourceSavedAt" FROM (
        SELECT d."uuid", d."imageMime", d."image", d."sourceSavedAt" FROM "DesignSnapshot" d
        WHERE d."linkUuid" = l.u AND d."error" IS NULL AND d."pinned" AND d."trigger" = 'proposal_submit'
          AND (plan.at IS NULL OR d."createdAt" >= plan.at)
        ORDER BY d."createdAt" DESC LIMIT 1
      ) n
      WHERE plan.at IS NULL OR date_trunc('second', n."sourceSavedAt") <= date_trunc('second', plan.at)
    ) s ON true` : [];
  const rowOf = new Map(rows.map((row) => [row.linkUuid, row]));

  const pictures: CheckOutcome["pictures"] = [];
  const designs: CheckedDesign[] = [];
  for (const link of links) {
    const listed = { linkUuid: link.uuid, title: link.title, kind: link.kind, providerName: providerNameOf(link.providerId) };
    if (!takesPictures(link)) {
      if (isAdded(link)) designs.push({ ...listed, result: "added", checked: true, failure: null, submitted: null, current: null });
      continue;
    }
    const row = rowOf.get(link.uuid);
    const failure = failed.get(link.uuid) ?? null;
    // The design tool itself says that the frame or file is gone, or that its owner can no longer open it.
    const missing = failure?.code === "not_found";
    const submitted = pictureOf(row?.submittedUuid ?? null, row?.submittedMime ?? null, row?.submittedSavedAt ?? null);
    const current = pictureOf(row?.currentUuid ?? null, row?.currentMime ?? null, row?.currentSavedAt ?? null);
    let result: DesignCheckResult;
    if (missing) result = "missing";
    else if (isAdded(link)) result = "added";
    else if (submitted && !row?.equal) result = "changed";
    else if (!submitted && current && submittedAt !== null && row?.savedLater) result = "no_submitted_picture";
    else result = failure ? "unchecked" : "same";
    const answeredByTool = !failure || missing;
    designs.push({ ...listed, result, checked: answeredByTool, failure: answeredByTool ? null : failure.code, submitted, current });
    pictures.push({ link, snapshotUuid: current?.snapshotUuid ?? null, failure });
  }
  for (const { providerId, ...design } of removed) {
    designs.push({ ...design, providerName: providerNameOf(providerId), result: "removed", checked: true, failure: null, submitted: null, current: null });
  }
  return {
    check: { needsConfirmation: designs.some((design) => NEEDS_CONFIRMATION.has(design.result)), submittedAt: submittedAtOf(proposal), designs },
    linkUuids, pictures,
  };
}

/** Who may approve a proposal: a person, or an agent with proposal:admin. Project access is checked separately. */
function requireApprover(auth: AuthContext): void {
  if (auth.type === "agent") {
    if (!(auth as AgentAuthContext).permissions.includes("proposal:admin")) throw new ApiError("FORBIDDEN", "Missing permission: proposal:admin", 403);
  } else if (auth.type !== "user") {
    throw new ApiError("FORBIDDEN", "Only users or admin agents can approve proposals", 403);
  }
}

/** The check that the approve window runs when it opens: which designs changed since the proposal was submitted. */
export async function checkDesigns(auth: AuthContext, proposalUuid: string): Promise<DesignCheck> {
  requireApprover(auth);
  requireDesignPermission(auth, "read");
  await requireEntityAccess(auth, "proposal", proposalUuid, "editor");
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid: auth.companyUuid },
    select: { uuid: true, companyUuid: true, status: true, submittedAt: true, submittedDesigns: true },
  });
  if (!proposal) throw new ApiError("NOT_FOUND", "Proposal not found", 404);
  if (proposal.status !== "pending") throw new ApiError("BAD_REQUEST", "Can only check the designs of a pending proposal", 400);
  return (await runDesignCheck(proposal, credentialActorOf(auth))).check;
}

interface Verdict {
  refuse: boolean;
  /** Per design, whether it differs from what was named. Null when no pictures were named. */
  changedSinceShown: Map<string, boolean> | null;
}

// Whether the approval may go on. A confirmation covers only what was shown.
async function judge(outcome: CheckOutcome, shown: ShownDesigns | undefined): Promise<Verdict> {
  const { designs } = outcome.check;
  const needsConfirmation = (design: CheckedDesign) => NEEDS_CONFIRMATION.has(design.result);
  if (!shown) return { refuse: designs.some(needsConfirmation), changedSinceShown: null };

  const listed = new Map(designs.map((design) => [design.linkUuid, design]));
  // Pictures with another ID can still be equal: after any edit in a file, all its designs get new snapshots.
  const pairs = shown.seen.flatMap(({ linkUuid, snapshotUuid }) => {
    const current = listed.get(linkUuid)?.current?.snapshotUuid;
    return snapshotUuid && current && snapshotUuid !== current ? [{ linkUuid, snapshotUuid, current }] : [];
  });
  // A named picture counts only if it is a successful snapshot of exactly this link.
  const equal = pairs.length ? await prisma.$queryRaw<{ linkUuid: string; snapshotUuid: string }[]>`SELECT p.l AS "linkUuid", p.n AS "snapshotUuid"
    FROM unnest(${pairs.map((pair) => pair.linkUuid)}::text[], ${pairs.map((pair) => pair.snapshotUuid)}::text[], ${pairs.map((pair) => pair.current)}::text[]) AS p(l, n, c)
    JOIN "DesignSnapshot" named ON named."uuid" = p.n AND named."linkUuid" = p.l AND named."error" IS NULL
    JOIN "DesignSnapshot" current ON current."uuid" = p.c
    WHERE named."imageMime" IS NOT DISTINCT FROM current."imageMime" AND named."image" IS NOT DISTINCT FROM current."image"` : [];
  const equalPairs = new Set(equal.map((row) => `${row.linkUuid} ${row.snapshotUuid}`));
  const samePicture = (named: string | null, design: CheckedDesign) => {
    const current = design.current?.snapshotUuid ?? null;
    return named === current || (!!named && !!current && equalPairs.has(`${design.linkUuid} ${named}`));
  };

  const changedSinceShown = new Map<string, boolean>();
  for (const design of designs) {
    const named = shown.seen.filter((entry) => entry.linkUuid === design.linkUuid);
    // Not named: it was added or removed after the pictures were shown, or the caller left it out.
    changedSinceShown.set(design.linkUuid, named.length
      ? named.some((entry) => !samePicture(entry.snapshotUuid, design) || (needsConfirmation(design) && entry.result !== design.result))
      : needsConfirmation(design));
  }
  // A design that the check does not list has no picture, and one that is neither linked nor removed is unknown.
  const unknown = shown.seen.some((entry) => !listed.has(entry.linkUuid) && !(outcome.linkUuids.includes(entry.linkUuid) && entry.snapshotUuid === null));
  const unconfirmed = !shown.confirmed && designs.some(needsConfirmation);
  return { refuse: unknown || unconfirmed || [...changedSinceShown.values()].some(Boolean), changedSinceShown };
}

// Confirming means having looked at the pictures, and that needs design:read.
const canConfirm = (auth: AuthContext | undefined) => !auth || hasDesignPermission(auth, "read");

// A caller that cannot confirm is refused whatever it sent, as soon as one design needs a confirmation.
const refuses = (outcome: CheckOutcome, verdict: Verdict, auth: AuthContext | undefined) =>
  verdict.refuse || (outcome.check.needsConfirmation && !canConfirm(auth));

function refusal(outcome: CheckOutcome, verdict: Verdict, auth: AuthContext | undefined): DesignChangedError {
  const readable = canConfirm(auth);
  const designs = outcome.check.designs.map(({ submitted, current, ...design }) => ({
    ...design,
    ...(readable && { submitted, current }),
    ...(verdict.changedSinceShown && { changedSinceShown: verdict.changedSinceShown.get(design.linkUuid) ?? false }),
  }));
  return new DesignChangedError(
    { needsConfirmation: outcome.check.needsConfirmation, submittedAt: outcome.check.submittedAt, designs } as DesignCheck | DesignCheckSummary,
    !readable && outcome.check.needsConfirmation ? CANNOT_CONFIRM_MESSAGE : CHANGED_MESSAGE,
  );
}

// A link was added or removed between the check and the commit.
class DesignLinksChanged extends Error {}

export interface DesignApproval {
  /** The number of designs per result, without `same`. Undefined when there is nothing to record. */
  counts?: Partial<Record<DesignCheckResult, number>>;
  /** Inside the approval's transaction, after the proposal's row is locked: makes the copies the approved pictures. */
  pinInTx(tx: Pick<ExtendedTransactionClient, "$queryRaw" | "$executeRaw">): Promise<void>;
  /** After a failed approval: removes the copies, and returns the error to throw. */
  fail(error: unknown): Promise<unknown>;
  /** After the commit: records the designs that got no approved picture. */
  recordMissingPictures(projectUuid: string): Promise<void>;
}

/**
 * Before the transaction of an approval: checks the designs, refuses with DesignChangedError when one needs a
 * confirmation that `shown` does not give, and copies the picture of every design. The copies are made here because
 * up to 50 designs of several megabytes do not fit safely into a transaction that holds the project's lock.
 */
export async function prepareDesignApproval(
  proposal: CheckedProposal,
  by: CredentialActor,
  auth: AuthContext | undefined,
  shown: ShownDesigns | undefined,
): Promise<DesignApproval> {
  // The transaction refuses a proposal that is not pending. Its designs are not checked, so that stays the answer.
  if (proposal.status !== "pending") return { pinInTx: async () => {}, fail: async (error) => error, recordMissingPictures: async () => {} };
  const outcome = await runDesignCheck(proposal, by);
  const verdict = await judge(outcome, shown);
  if (refuses(outcome, verdict, auth)) throw refusal(outcome, verdict, auth);

  // Always the server's own current picture, never an ID that the caller sent.
  const sources = outcome.pictures.flatMap((picture) => picture.snapshotUuid ? [picture.snapshotUuid] : []);
  const copies = sources.map(() => randomUUID());
  if (copies.length) {
    await prisma.$executeRaw`INSERT INTO "DesignSnapshot" (
        "uuid", "linkUuid", "trigger", "pinned", "sourceRevision", "sourceSavedAt", "imageMime", "image", "imageReduced", "tokens", "code", "createdByUuid", "createdAt"
      )
      SELECT p.copy, s."linkUuid", 'proposal_approve', false, s."sourceRevision", s."sourceSavedAt", s."imageMime", s."image", s."imageReduced", s."tokens", s."code",
        ${by.actorUuid}, (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      FROM unnest(${sources}::text[], ${copies}::text[]) AS p(source, copy)
      JOIN "DesignSnapshot" s ON s."uuid" = p.source`;
  }
  const discard = async () => {
    if (!copies.length) return;
    // If this fails too, the copies stay unpinned, and no reader takes them as approved.
    await prisma.$executeRaw`DELETE FROM "DesignSnapshot" WHERE "uuid" = ANY(${copies}::text[]) AND NOT "pinned"`.catch((err: unknown) => {
      log.error({ err, proposalUuid: proposal.uuid }, "Copies of design pictures could not be removed after a failed approval");
    });
  };

  const counts: Partial<Record<DesignCheckResult, number>> = {};
  for (const { result } of outcome.check.designs) if (result !== "same") counts[result] = (counts[result] ?? 0) + 1;

  return {
    ...(Object.keys(counts).length && { counts }),
    async pinInTx(tx) {
      // The lock that a revoke and a stored snapshot take. A submission picture that ends now waits here, finds the
      // proposal approved and stays unpinned.
      const locked = await tx.$queryRaw<{ uuid: string }[]>`SELECT "uuid" FROM "DesignLink"
        WHERE "companyUuid" = ${proposal.companyUuid} AND "proposalUuid" = ${proposal.uuid} ORDER BY "uuid" FOR UPDATE`;
      const now = new Set(locked.map((link) => link.uuid));
      if (now.size !== outcome.linkUuids.length || outcome.linkUuids.some((uuid) => !now.has(uuid))) throw new DesignLinksChanged();
      if (!copies.length) return;
      // Readers take the newest pinned row. Other rows can carry a later time from the app's clock, and a submission
      // picture stored after the copies would win, so each copy moves behind the newest row of its link.
      const pinned = await tx.$executeRaw`UPDATE "DesignSnapshot" s SET "pinned" = true, "createdAt" = GREATEST(
          (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),
          (SELECT max(o."createdAt") FROM "DesignSnapshot" o WHERE o."linkUuid" = s."linkUuid" AND o."uuid" <> s."uuid") + interval '1 millisecond'
        )
        WHERE s."uuid" = ANY(${copies}::text[])`;
      if (pinned !== copies.length) throw new DesignLinksChanged();
    },
    async fail(error) {
      await discard();
      if (!(error instanceof DesignLinksChanged)) return error;
      const again = await runDesignCheck(proposal, by);
      return refusal(again, await judge(again, shown), auth);
    },
    async recordMissingPictures(projectUuid) {
      const failures: PinFailure[] = outcome.pictures.filter((picture) => !picture.snapshotUuid).map(({ link, failure }) => ({
        linkUuid: link.uuid, title: link.title, code: failure?.code ?? "not_found", message: failure?.message ?? "This design has no picture yet",
      }));
      await recordPinFailures({ uuid: proposal.uuid, companyUuid: proposal.companyUuid, projectUuid }, by, "proposal_approve", failures);
    },
  };
}
