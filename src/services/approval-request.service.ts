// Approval requests: an agent asks a person for one decision on an item; the answer wakes the agent.

import { eventBus } from "@/lib/event-bus";
import { visibleDescriptionRevision } from "./description-mention-revision";
import logger from "@/lib/logger";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import type { ApprovalRequest } from "@/generated/prisma/client";
import type { AuthContext } from "@/types/auth";
import {
  APPROVAL_LIMITS,
  APPROVAL_TARGET_TYPES,
  isApprovalTargetType,
  type ApprovalAddressee,
  type ApprovalLink,
  type ApprovalOption,
  type ApprovalRequestErrorCode,
  type ApprovalRequestForPage,
  type ApprovalRequestForViewer,
  type ApprovalRequestStatus,
  type ApprovalRequestView,
  type ApprovalTargetType,
  type ClosedApprovalRequest,
} from "@/types/approval-request";
import { addressesUser } from "@/types/question-round";
import { createActivityInTx } from "./activity.service";
import {
  approvalTargetKey,
  loadApprovalTargets,
  type ApprovalTarget,
  type ApprovalTargetRef,
} from "./approval-request-target";
import { isWorkspaceAdmin } from "./design-plugins/permissions";
import { enqueueApprovalNotices } from "./external-comms/user-notices-enqueue";
import { createNotificationInCommit, type CommitNotification } from "./notification.service";
import { canActorAccessProject, getProjectAccess } from "./project-access.service";
import { applyTaskSetAnswer } from "./task-set-change.service";
import { lockLiveAgent, tryLockLiveAgent } from "./task-owner-change";

const requestLogger = logger.child({ module: "approval-request" });

export class ApprovalRequestError extends Error {
  constructor(public readonly code: ApprovalRequestErrorCode, message: string) {
    super(message);
    this.name = "ApprovalRequestError";
  }
}

export interface ApprovalRequestActor {
  type: string;
  uuid: string;
}

export interface CreateApprovalRequestParams {
  companyUuid: string;
  actor: ApprovalRequestActor;
  targetType: ApprovalTargetType;
  targetUuid: string;
  question: string;
  options: ApprovalOption[];
  recommendedOptionId?: string;
  details?: string;
  links?: ApprovalLink[];
  addressees?: ApprovalAddressee[];
  reference?: string;
}

// ===== Validation =====

const invalid = (message: string) => new ApprovalRequestError("INVALID_PARAM", message);

function requiredText(value: unknown, max: number, name: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw invalid(`${name} is required`);
  if (text.length > max) throw invalid(`${name} is limited to ${max} characters`);
  return text;
}

const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029]+/g;
const oneLine = (text: string) => text.replace(LINE_BREAKS, " ").trim();

function requiredLine(value: unknown, max: number, name: string): string {
  const text = requiredText(value, max, name);
  if (text !== oneLine(text)) throw invalid(`${name} must be on one line`);
  return text;
}

function optionalText(value: unknown, max: number, name: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(`${name} must be text`);
  return value.trim() ? requiredText(value, max, name) : null;
}

function validateOptions(options: unknown): ApprovalOption[] {
  const { optionsMin, optionsMax } = APPROVAL_LIMITS;
  if (!Array.isArray(options) || options.length < optionsMin || options.length > optionsMax) {
    throw invalid(`Give ${optionsMin} to ${optionsMax} answers`);
  }
  const seen = new Set<string>();
  return options.map((option: Partial<ApprovalOption> | null) => {
    const id = requiredLine(option?.id, APPROVAL_LIMITS.optionId, "Answer id");
    if (seen.has(id)) throw invalid(`Answer id '${id}' is used twice`);
    seen.add(id);
    const description = optionalText(option?.description, APPROVAL_LIMITS.optionDescription, "Answer description");
    return { id, label: requiredLine(option?.label, APPROVAL_LIMITS.optionLabel, "Answer label"), ...(description ? { description } : {}) };
  });
}

function validateLinks(links: unknown): ApprovalLink[] {
  if (links === undefined || links === null) return [];
  if (!Array.isArray(links) || links.length > APPROVAL_LIMITS.links) {
    throw invalid(`Give at most ${APPROVAL_LIMITS.links} links`);
  }
  return links.map((link: Partial<ApprovalLink> | null) => {
    const url = requiredText(link?.url, APPROVAL_LIMITS.linkUrl, "Link URL");
    if (!URL.canParse(url) || !["http:", "https:"].includes(new URL(url).protocol)) {
      throw invalid(`Link '${url}' must be an http or https URL`);
    }
    return { label: requiredText(link?.label, APPROVAL_LIMITS.linkLabel, "Link label"), url };
  });
}

function validateFields(params: CreateApprovalRequestParams) {
  if (!isApprovalTargetType(params.targetType)) {
    throw invalid(`Invalid targetType '${String(params.targetType)}'; expected one of ${APPROVAL_TARGET_TYPES.join(", ")}`);
  }
  const options = validateOptions(params.options);
  const recommendedOptionId = optionalText(params.recommendedOptionId, APPROVAL_LIMITS.optionId, "Recommended answer");
  if (recommendedOptionId && !options.some((o) => o.id === recommendedOptionId)) {
    throw invalid(`Recommended answer '${recommendedOptionId}' is not one of the answers`);
  }
  if (params.reference && params.reference.length > APPROVAL_LIMITS.reference) {
    throw invalid(`Reference is limited to ${APPROVAL_LIMITS.reference} characters`);
  }
  return {
    question: requiredLine(params.question, APPROVAL_LIMITS.question, "Question"),
    details: optionalText(params.details, APPROVAL_LIMITS.details, "Background"),
    options,
    recommendedOptionId,
    links: validateLinks(params.links),
    reference: params.reference || null,
  };
}

async function resolveAddressees(
  { companyUuid, actor, addressees }: CreateApprovalRequestParams,
  projectUuid: string,
): Promise<ApprovalAddressee[]> {
  let uuids: string[];
  if (addressees?.length) {
    if (addressees.length > APPROVAL_LIMITS.addressees) throw invalid(`At most ${APPROVAL_LIMITS.addressees} addressees`);
    if (addressees.some((a) => a?.type !== "user" || typeof a.uuid !== "string")) {
      throw invalid("Only people can be addressed: each addressee needs type 'user' and a uuid");
    }
    uuids = [...new Set(addressees.map((a) => a.uuid))];
  } else {
    const agent = await prisma.agent.findFirst({ where: { companyUuid, uuid: actor.uuid }, select: { ownerUuid: true } });
    if (!agent?.ownerUuid) throw invalid("This agent has no owner, so name the addressees");
    uuids = [agent.ownerUuid];
  }
  const active = new Set((await prisma.user.findMany({
    where: { companyUuid, uuid: { in: uuids }, status: "active", deletedAt: null }, select: { uuid: true },
  })).map((u) => u.uuid));
  const allowed = await Promise.all(uuids.map(async (uuid) =>
    active.has(uuid) && canActorAccessProject(companyUuid, { type: "user", uuid }, projectUuid, "viewer")));
  const refused = uuids.find((_, i) => !allowed[i]);
  if (refused) throw invalid(`Addressee '${refused}' is not an active person with access to this project`);
  return uuids.map((uuid) => ({ type: "user", uuid }));
}

/** Loads the item again under a lock. It must still be in the project the caller was checked against. */
async function lockTarget(tx: ExtendedTransactionClient, companyUuid: string, ref: ApprovalTargetRef, projectUuid: string, forWrite = false) {
  if (forWrite && ref.targetType === "idea") await tx.$queryRaw`SELECT 1 AS locked FROM "Idea" WHERE "uuid" = ${ref.targetUuid} FOR UPDATE`;
  else await LOCK_TARGET[ref.targetType as ApprovalTargetType](tx, ref.targetUuid);
  const target = await loadTarget(companyUuid, ref, tx);
  if (target && target.projectUuid !== projectUuid) {
    throw new ApprovalRequestError("CONFLICT", "This item was moved to another project. Try again.");
  }
  return target;
}

function requireAvailable(target: ApprovalTarget | undefined, targetType: string): asserts target is ApprovalTarget {
  if (!target || target.unavailable === "closed") {
    throw new ApprovalRequestError("TARGET_CLOSED", `This ${targetType} is closed or no longer exists`);
  }
  if (target.unavailable === "deploy") {
    throw new ApprovalRequestError("DEPLOY_NOT_ALLOWED", "Deployments have their own approval and cannot use an approval request");
  }
}

async function loadTarget(companyUuid: string, ref: ApprovalTargetRef, db?: ExtendedTransactionClient) {
  return (await loadApprovalTargets(companyUuid, [ref], db)).get(approvalTargetKey(ref));
}

// ===== Views =====

const rows = <T>(value: unknown) => (Array.isArray(value) ? value as T[] : []);

type ActorNames = Awaited<ReturnType<typeof batchResolveActorIdentities>>;

function toPageView(r: ApprovalRequest, target: ApprovalTarget | undefined, names: ActorNames): ApprovalRequestForPage {
  return {
    uuid: r.uuid,
    targetType: r.targetType as ApprovalTargetType,
    targetUuid: r.targetUuid,
    question: r.question,
    details: r.details,
    options: rows<ApprovalOption>(r.options),
    recommendedOptionId: r.recommendedOptionId,
    links: rows<ApprovalLink>(r.links),
    addressees: rows<ApprovalAddressee>(r.addressees),
    status: r.status as ApprovalRequestStatus,
    createdByUuid: r.createdByUuid,
    createdByName: names.get(`agent:${r.createdByUuid}`)?.name ?? null,
    selectedOptionId: r.selectedOptionId,
    note: r.note,
    answeredByUuid: r.answeredByUuid,
    answeredByName: r.answeredByUuid ? names.get(`user:${r.answeredByUuid}`)?.name ?? null : null,
    answeredAt: r.answeredAt?.toISOString() ?? null,
    withdrawnAt: r.withdrawnAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    unavailable: !target || target.unavailable !== null,
  };
}

/** The view for agents. A page gets `toPageView`. */
function toView(r: ApprovalRequest, target: ApprovalTarget | undefined, names: ActorNames): ApprovalRequestView {
  return { ...toPageView(r, target, names), companyUuid: r.companyUuid, reference: r.reference };
}

/** The asking agent and, once answered, the person who answered: the names a view shows. */
const viewActors = (r: ApprovalRequest) => [
  { type: "agent", uuid: r.createdByUuid },
  ...(r.answeredByUuid ? [{ type: "user", uuid: r.answeredByUuid }] : []),
];

async function toViews(companyUuid: string, requests: ApprovalRequest[]): Promise<ApprovalRequestView[]> {
  if (requests.length === 0) return [];
  const [targets, names] = await Promise.all([
    loadApprovalTargets(companyUuid, requests),
    batchResolveActorIdentities(companyUuid, requests.flatMap(viewActors)),
  ]);
  return requests.map((r) => toView(r, targets.get(approvalTargetKey(r)), names));
}

async function findRequest(companyUuid: string, uuid: string): Promise<ApprovalRequest> {
  const request = await prisma.approvalRequest.findFirst({ where: { companyUuid, uuid } });
  if (!request) throw new ApprovalRequestError("NOT_FOUND", "Approval request not found");
  return request;
}

interface TargetFilter {
  companyUuid: string;
  targetType: ApprovalTargetType;
  targetUuid: string;
}

/** The requests on an item, newest first: all of them, or one page. */
export async function listForTarget(
  { companyUuid, targetType, targetUuid, skip, take }: TargetFilter & { skip?: number; take?: number },
): Promise<ApprovalRequestView[]> {
  return toViews(companyUuid, await prisma.approvalRequest.findMany({
    where: { companyUuid, targetType, targetUuid }, orderBy: { id: "desc" }, skip, take,
  }));
}

export async function countForTarget({ companyUuid, targetType, targetUuid }: TargetFilter): Promise<number> {
  return prisma.approvalRequest.count({ where: { companyUuid, targetType, targetUuid } });
}

/** The newest requests an item's page loads, besides older open ones; an item rarely has more than a few. */
export const VIEWER_LIST_MAX = 100;

/**
 * One item's requests for its page, newest first, every open one included, with what this viewer may do.
 * NOT_FOUND when the viewer cannot see the item, decided on the read made here and not on an earlier check.
 */
export async function listForViewer(
  auth: AuthContext,
  { targetType, targetUuid }: Omit<TargetFilter, "companyUuid">,
): Promise<ApprovalRequestForViewer[]> {
  const { companyUuid } = auth;
  const where = { companyUuid, targetType, targetUuid };
  const [target, requests] = await Promise.all([
    visibleTarget(auth, { targetType, targetUuid }),
    prisma.approvalRequest.findMany({ where, orderBy: { id: "desc" }, take: VIEWER_LIST_MAX }),
  ]);
  if (!target) throw new ApprovalRequestError("NOT_FOUND", "Item not found");
  if (requests.length === 0) return [];
  if (requests.length === VIEWER_LIST_MAX) {
    requests.push(...await prisma.approvalRequest.findMany({
      where: { ...where, status: "open", id: { lt: requests[requests.length - 1].id } }, orderBy: { id: "desc" },
    }));
  }
  const people = (r: ApprovalRequest) => rows<ApprovalAddressee>(r.addressees);
  const names = await batchResolveActorIdentities(companyUuid, requests.flatMap((r) => [
    ...viewActors(r),
    ...people(r).map((a) => ({ type: "user", uuid: a.uuid })),
  ]));
  return requests.map((r) => {
    const view = toPageView(r, target, names);
    return {
      ...view,
      canAnswer: auth.type === "user" && view.status === "open" && !view.unavailable && isAnswerer(auth, r.addressees),
      addresseeNames: people(r).flatMap((a) => names.get(`user:${a.uuid}`)?.name ?? []),
      unavailableReason: target.unavailable,
    };
  });
}

// ===== Transitions =====

type RequestActivity = "approval_requested" | "approval_answered" | "approval_withdrawn";

async function recordActivity(
  tx: ExtendedTransactionClient, request: ApprovalRequest, projectUuid: string,
  action: RequestActivity, actor: ApprovalRequestActor,
) {
  const revision = action === "approval_answered"
    ? await visibleDescriptionRevision(tx, request.companyUuid, request.targetType, request.targetUuid) : undefined;
  return createActivityInTx(tx, {
    companyUuid: request.companyUuid, projectUuid,
    ...(revision !== undefined && { visibleDescriptionRevision: revision }),
    targetType: request.targetType as ApprovalTargetType, targetUuid: request.targetUuid,
    actorType: actor.type, actorUuid: actor.uuid, action, value: { requestUuid: request.uuid, question: request.question },
  });
}

/** Live updates after the commit. The change is saved, so a failure here is logged and not reported. */
function announce(request: ApprovalRequest, projectUuid: string, actorUuid: string, publishActivity: () => void) {
  const emitChange = () => eventBus.emitChange({
    companyUuid: request.companyUuid, projectUuid, entityType: request.targetType as ApprovalTargetType,
    entityUuid: request.targetUuid, action: "updated", actorUuid,
  });
  for (const step of [publishActivity, emitChange]) {
    try {
      step();
    } catch (error) {
      requestLogger.error({ err: error, requestUuid: request.uuid }, "Approval request saved, but a live update failed");
    }
  }
}

/**
 * Raises a request, or returns the agent's open one with the same question on the same item. `onCreated` runs in the same
 * transaction after a new request is saved, so what it saves exists only together with the request. It doesn't run for an
 * open request that is returned.
 */
export async function createRequest(
  params: CreateApprovalRequestParams,
  onCreated?: (tx: ExtendedTransactionClient, request: ApprovalRequest) => Promise<void>,
): Promise<{ request: ApprovalRequestView; existing: boolean }> {
  const { companyUuid, actor, targetType, targetUuid } = params;
  if (actor.type !== "agent") throw new ApprovalRequestError("NOT_ALLOWED", "Only an agent can raise an approval request");
  const fields = validateFields(params);
  const target = await loadTarget(companyUuid, params);
  requireAvailable(target, targetType);
  const { projectUuid } = target;
  const [addressees, names] = await Promise.all([
    resolveAddressees(params, projectUuid), batchResolveActorIdentities(companyUuid, [actor]),
  ]);

  const { request, publish } = await prisma.$transaction(async (tx) => {
    await lockLiveAgent(tx, companyUuid, actor.uuid);
    // Serializes creates on one item, so the duplicate check and the limit hold.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`approval-request:${targetType}:${targetUuid}`}, 0))`;
    requireAvailable(await lockTarget(tx, companyUuid, params, projectUuid), targetType);
    const open = await tx.approvalRequest.findMany({ where: { companyUuid, targetType, targetUuid, status: "open" } });
    const duplicate = open.find((r) => r.createdByUuid === actor.uuid && r.question === fields.question);
    if (duplicate) return { request: duplicate, publish: null };
    if (open.length >= APPROVAL_LIMITS.openPerTarget) {
      throw new ApprovalRequestError("TOO_MANY_OPEN", `This ${targetType} already has ${APPROVAL_LIMITS.openPerTarget} open approval requests`);
    }
    const created = await tx.approvalRequest.create({
      data: {
        ...fields, companyUuid, targetType, targetUuid, createdByUuid: actor.uuid, addressees,
      },
    });
    await enqueueApprovalNotices(tx, created, addressees.map((a) => a.uuid));
    await onCreated?.(tx, created);
    const activity = await recordActivity(tx, created, projectUuid, "approval_requested", actor);
    return { request: created, publish: activity.publish };
  });
  if (publish) announce(request, projectUuid, actor.uuid, publish);
  return { request: toView(request, target, names), existing: !publish };
}

/** The item, if this caller can see its project. */
async function visibleTarget(auth: AuthContext, ref: ApprovalTargetRef): Promise<ApprovalTarget | null> {
  const target = await loadTarget(auth.companyUuid, ref);
  return target && (await getProjectAccess(auth, target.projectUuid)).project ? target : null;
}

const isAnswerer = (auth: AuthContext, addressees: unknown) => addressesUser(addressees, auth.actorUuid) || isWorkspaceAdmin(auth);

/** People only: an addressee or a workspace admin, who can also see the project. */
export async function canAnswer(
  auth: AuthContext,
  request: ApprovalTargetRef & { companyUuid: string; addressees: unknown },
): Promise<boolean> {
  if (auth.type !== "user" || auth.companyUuid !== request.companyUuid) return false;
  return isAnswerer(auth, request.addressees) && (await visibleTarget(auth, request)) !== null;
}

// FOR SHARE: a close, delete or deployment change waits until the answer commits.
const LOCK_TARGET: Record<ApprovalTargetType, (tx: ExtendedTransactionClient, uuid: string) => Promise<unknown>> = {
  idea: (tx, uuid) => tx.$queryRaw`SELECT 1 AS locked FROM "Idea" WHERE "uuid" = ${uuid} FOR SHARE`,
  proposal: (tx, uuid) => tx.$queryRaw`SELECT 1 AS locked FROM "Proposal" WHERE "uuid" = ${uuid} FOR SHARE`,
  task: (tx, uuid) => tx.$queryRaw`SELECT 1 AS locked FROM "Task" WHERE "uuid" = ${uuid} FOR SHARE`,
  document: (tx, uuid) => tx.$queryRaw`SELECT 1 AS locked FROM "Document" WHERE "uuid" = ${uuid} FOR SHARE`,
};

const alreadyClosed = () => new ApprovalRequestError("ALREADY_CLOSED", "This request was already answered or withdrawn");
const notTheAsker = () => new ApprovalRequestError("NOT_ALLOWED", "Only the agent that has this request now can withdraw it");

/**
 * Locks the request while it is open, or throws ALREADY_CLOSED. `updateMany` cannot do this:
 * Prisma selects the matching ids first and updates by id, without checking `status` again.
 * Returns the agent that has the request now. A hand-off of the task gives the previous owner's open
 * requests to the new owner, so this can differ from what the caller read before its transaction.
 */
async function lockOpenRequest(tx: ExtendedTransactionClient, requestUuid: string): Promise<string> {
  const open = await tx.$queryRaw<{ createdByUuid: string }[]>`
    SELECT "createdByUuid" FROM "ApprovalRequest" WHERE "uuid" = ${requestUuid} AND "status" = 'open' FOR UPDATE`;
  if (open.length === 0) throw alreadyClosed();
  return open[0].createdByUuid;
}

/** The request changed hands between the read and the lock. Nothing was written; the answer starts again. */
class AskerChanged extends Error {}

/** A hand-off is rare and takes one attempt more. This many in a row means something else is wrong. */
const ANSWER_ATTEMPTS = 3;

/**
 * Another wake of the same agent created its session at the same moment: a hand-off's own wake, for one. The
 * database refused the second row and the whole answer rolled back.
 */
const sessionTaken = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "P2002";

interface AnswerParams {
  auth: AuthContext;
  requestUuid: string;
  optionId: string;
  note?: string;
}

/**
 * Records the final answer and wakes the agent that has the request, in one commit. Starts again when the
 * task was handed off meanwhile, so that the new owner is woken and never the previous one.
 */
export async function answerRequest(params: AnswerParams): Promise<ApprovalRequestForPage> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await answerOnce(params);
    } catch (error) {
      const changedHands = error instanceof AskerChanged;
      if (!changedHands && !sessionTaken(error)) throw error;
      if (attempt === ANSWER_ATTEMPTS) {
        throw changedHands ? new ApprovalRequestError("CONFLICT", "This request changed hands during the answer. Try again.") : error;
      }
      // Let the other wake finish before asking for its session again.
      if (!changedHands) await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
    }
  }
}

async function answerOnce({ auth, requestUuid, optionId, note }: AnswerParams): Promise<ApprovalRequestForPage> {
  if (auth.type !== "user") throw new ApprovalRequestError("NOT_ALLOWED", "Only a person can answer an approval request");
  const { companyUuid } = auth;
  const request = await findRequest(companyUuid, requestUuid);
  const target = await visibleTarget(auth, request);
  if (!target) throw new ApprovalRequestError("NOT_FOUND", "Approval request not found");
  if (!isAnswerer(auth, request.addressees)) {
    throw new ApprovalRequestError("NOT_ALLOWED", "Only an addressee or a workspace admin can answer this request");
  }
  if (request.status !== "open") throw alreadyClosed();
  requireAvailable(target, request.targetType);
  const option = rows<ApprovalOption>(request.options).find((o) => o.id === optionId);
  if (!option) throw invalid(`'${optionId}' is not one of the answers`);
  const answerNote = optionalText(note, APPROVAL_LIMITS.note, "Note");

  const actor = { type: "user", uuid: auth.actorUuid };
  const [names, project] = await Promise.all([
    batchResolveActorIdentities(companyUuid, [actor, { type: "agent", uuid: request.createdByUuid }]),
    prisma.project.findFirst({ where: { companyUuid, uuid: target.projectUuid }, select: { name: true } }),
  ]);
  const actorName = oneLine(names.get(`user:${actor.uuid}`)?.name ?? "Unknown");
  const title = oneLine(target.title);

  let saved: { request: ApprovalRequest; publish: () => void; publishSets: (() => void) | null } | undefined;
  const commit: CommitNotification = async (write) => {
    // Every query in here must use `tx`: PGlite has one connection and would hang.
    const { stored, ...committed } = await prisma.$transaction(async (tx) => {
      // The agent's deletion locks it first too, then removes the session that this answer writes. A request can outlive its agent.
      await tryLockLiveAgent(tx, companyUuid, request.createdByUuid);
      // For writing when the item is an idea: approving the first sets of its tasks saves the idea's feature branch choice,
      // and two answers that each hold a shared lock on the idea would wait for each other there.
      requireAvailable(await lockTarget(tx, companyUuid, request, target.projectUuid, true), request.targetType);
      if (await lockOpenRequest(tx, requestUuid) !== request.createdByUuid) throw new AskerChanged();
      const answered = await tx.approvalRequest.update({
        where: { uuid: requestUuid },
        data: {
          status: "answered", selectedOptionId: option.id, note: answerNote,
          answeredByUuid: actor.uuid, answeredAt: new Date(),
        },
      });
      const { publish } = await recordActivity(tx, request, target.projectUuid, "approval_answered", actor);
      // A request for a new set of tasks is found by its stored UUID. For every other request this does nothing.
      const publishSets = await applyTaskSetAnswer(tx, answered, option.id);
      return { stored: await write(tx), request: answered, publish, publishSets };
    });
    saved = committed;
    return stored;
  };

  try {
    await createNotificationInCommit({
      companyUuid, projectUuid: target.projectUuid, projectName: project?.name ?? "",
      recipientType: "agent", recipientUuid: request.createdByUuid,
      entityType: request.targetType, entityUuid: request.targetUuid, entityTitle: title,
      // Every installed daemon already wakes on `mentioned` and shows its message.
      action: "mentioned",
      resumeOwnSession: true,
      // One line each, so no field can add its own "Answer:" line. The answerer's note may span lines.
      message: [
        `${actorName} answered your approval request on ${request.targetType} "${title}".`,
        `Question: ${oneLine(request.question)}`,
        `Answer: ${oneLine(option.label)} (answer ID: ${oneLine(option.id)})`,
        `Request UUID: ${request.uuid}`,
        ...(request.reference ? [`Reference: ${oneLine(request.reference)}`] : []),
        // A daemon from before the answer marker shows a busy agent only the newest of several mentions on one item.
        `This answer does not approve a deploy. For other answers on this ${request.targetType}, use chorus_get_approval_requests.`,
        ...(answerNote ? [`Note: ${answerNote}`] : []),
        // Installed Hermes plugins would otherwise take a recent comment by this person for the cause and drop the wake.
        `${actorName} mentioned you: "answer to approval request ${request.uuid}"`,
      ].join("\n"),
      actorType: "user", actorUuid: actor.uuid, actorName,
      // Tells the daemon this mention is an answer, so it is never folded into a newer mention.
      approvalRequestUuid: request.uuid,
    }, commit);
  } catch (error) {
    // Delivery can also fail after the commit; the answer is saved by then.
    if (!saved) throw error;
    requestLogger.error({ err: error, requestUuid }, "Approval answer saved, but its live delivery failed");
  }
  if (!saved) throw new Error("The approval answer was not committed");
  announce(saved.request, target.projectUuid, actor.uuid, saved.publish);
  saved.publishSets?.();
  return toPageView(saved.request, target, names);
}

/** How a request closed, for a person whose answer came too late. Null while it is open, or when they cannot open its item. */
export async function getClosedRequest(auth: AuthContext, requestUuid: string): Promise<ClosedApprovalRequest | null> {
  const { companyUuid } = auth;
  const request = await prisma.approvalRequest.findFirst({ where: { companyUuid, uuid: requestUuid } });
  if (!request || request.status === "open") return null;
  const [target, names] = await Promise.all([
    visibleTarget(auth, request),
    batchResolveActorIdentities(companyUuid, viewActors(request)),
  ]);
  if (!target) return null;
  return {
    request: toPageView(request, target, names),
    answeredByCaller: auth.type === "user" && request.answeredByUuid === auth.actorUuid,
  };
}

/** The agent that has the open request takes it back: the one that asked, or the one a hand-off gave it to. */
export async function withdrawRequest({ companyUuid, actor, requestUuid }: {
  companyUuid: string; actor: ApprovalRequestActor; requestUuid: string;
}): Promise<ApprovalRequestView> {
  const request = await findRequest(companyUuid, requestUuid);
  if (actor.type !== "agent" || request.createdByUuid !== actor.uuid) throw notTheAsker();
  const target = await loadTarget(companyUuid, request);
  if (!target) throw new ApprovalRequestError("NOT_FOUND", "Approval request not found");
  const names = await batchResolveActorIdentities(companyUuid, [actor]);
  const { withdrawn, publish } = await prisma.$transaction(async (tx) => {
    if (!await lockTarget(tx, companyUuid, request, target.projectUuid)) {
      throw new ApprovalRequestError("NOT_FOUND", "Approval request not found");
    }
    // A hand-off that committed after the check above gave the request to another agent.
    if (await lockOpenRequest(tx, requestUuid) !== actor.uuid) throw notTheAsker();
    const row = await tx.approvalRequest.update({ where: { uuid: requestUuid }, data: { status: "withdrawn", withdrawnAt: new Date() } });
    // A set that this request asked for is declined: no task has moved.
    await applyTaskSetAnswer(tx, row, null);
    const activity = await recordActivity(tx, request, target.projectUuid, "approval_withdrawn", actor);
    return { withdrawn: row, publish: activity.publish };
  });
  announce(withdrawn, target.projectUuid, actor.uuid, publish);
  return toView(withdrawn, target, names);
}
