import logger from "@/lib/logger";
import { PRODUCT_NAME } from "@/lib/brand";
import { prisma } from "@/lib/prisma";
import { canActorAccessProject, requireEntityAccess, resolveEntityProjectUuid } from "@/services/project-access.service";
import type { AgentAuthContext } from "@/types/auth";
import { agentIconUrl } from "./agent-icon";
import { workspaceProviders } from "./delivery";
import { externalProviders } from "./index";
import { storeOutboundPost } from "./outbound-receipts";
import { recordLaterParts, threadMessage } from "./message-parts";
import {
  wasRejected, type ExternalChannelProvider, type ExternalIdKind, type ExternalProviderModule, type ReadRequest, type SendRequest,
} from "./provider";
import { commonSettings, findProviderModule, listProviderModules, providerModule, providersByState } from "./registry";
import { withAuthor } from "./relay-message";

const log = logger.child({ module: "external-comms.outbound" });

export const externalEntityTypes = ["idea", "proposal", "task", "document", "schedule"] as const;
export interface ExternalEntity {
  type: typeof externalEntityTypes[number];
  uuid: string;
}

export interface ExternalAudit {
  provider: string | null;
  channel: string | null;
  ts: string | null;
  permalink: string | null;
  entity: ExternalEntity | null;
}

const ids = (modules: { id: string }[]) => modules.map(({ id }) => id).join(", ");

/** The provider a tool call is for: the requested one, else the only one that is enabled. It can be a disabled one. */
export async function chooseProvider(companyUuid: string, requested?: string): Promise<ExternalProviderModule> {
  if (requested !== undefined) {
    const found = findProviderModule(requested);
    if (!found) throw new Error(`Unknown provider. Set provider to one of: ${ids(listProviderModules())}`);
    return found;
  }
  const { enabled, broken } = providersByState();
  const candidates = enabled.length ? enabled : listProviderModules();
  if (candidates.length === 1) return candidates[0];
  if (!enabled.length) {
    throw new Error(broken.length
      ? `The settings of ${broken.map(({ displayName }) => displayName).join(", ")} could not be read`
      : "External communications is disabled");
  }
  const serving = (await workspaceProviders(prisma, companyUuid)).map(providerModule);
  if (!serving.length) throw new Error("External communications is unavailable in this workspace");
  if (serving.length > 1) throw new Error(`More than one provider is enabled. Set provider to one of: ${ids(serving)}`);
  return serving[0];
}

// `chorus_slack.py` in symbolik-devai matches exact error texts from this file, to tell whether a message was sent.
export function runningProvider({ id, displayName }: ExternalProviderModule): ExternalChannelProvider {
  if (!commonSettings(id).enabled) throw new Error(`${displayName} external communications is disabled`);
  const provider = externalProviders.get(id);
  if (!provider) throw new Error(`${displayName} external communications is enabled but unavailable`);
  return provider;
}

/** `input` is the name of the tool input that holds the ID. */
export function requireId(provider: ExternalChannelProvider, kind: ExternalIdKind, input: string, id: string): void {
  const problem = provider.idProblem(kind, id);
  if (problem) throw new Error(`Invalid ${input}: use ${problem}`);
}

export async function requireDirectMessageAccess(provider: ExternalChannelProvider, auth: AgentAuthContext, channel: string, thread?: string) {
  if (thread) {
    const ts = await threadMessage(prisma, { provider: provider.id, channel, thread });
    const root = await prisma.externalPost.findUnique({
      where: { provider_channel_ts: { provider: provider.id, channel, ts } },
    });
    if (root?.thread === null && root.companyUuid === auth.companyUuid && root.agentUuid === auth.actorUuid) {
      if (!root.entityType || !root.entityUuid) return;
      const project = await resolveEntityProjectUuid(auth.companyUuid, root.entityType, root.entityUuid);
      if (project && await canActorAccessProject(auth.companyUuid, { type: "agent", uuid: auth.actorUuid }, project, "viewer")) return;
    }
  }
  if (auth.ownerUuid) {
    const identity = await prisma.externalUserIdentity.findUnique({
      where: { provider_companyUuid_userUuid: { provider: provider.id, companyUuid: auth.companyUuid, userUuid: auth.ownerUuid } },
    });
    if (identity && await provider.openDirectMessage(identity.externalUser, { reportOutboundFailure: true }) === channel) return;
  }
  throw new Error(`This ${providerModule(provider.id).displayName} DM is outside the calling agent's access`);
}

export async function resolveRecipient(provider: ExternalChannelProvider, auth: AgentAuthContext,
  recipient: { externalUserId: string } | { chorusUserUuid: string }): Promise<string> {
  if ("externalUserId" in recipient) {
    requireId(provider, "user", "externalUserId", recipient.externalUserId);
    return recipient.externalUserId;
  }
  const { chorusUserUuid } = recipient;
  const key = { provider: provider.id, companyUuid: auth.companyUuid, userUuid: chorusUserUuid };
  const identity = await prisma.externalUserIdentity.findUnique({
    where: { provider_companyUuid_userUuid: key },
    select: { externalUser: true },
  });
  if (!identity || !await prisma.user.findFirst({
    where: { uuid: chorusUserUuid, companyUuid: auth.companyUuid, status: "active", deletedAt: null },
    select: { uuid: true },
  })) {
    throw new Error(`No ${providerModule(provider.id).displayName} user is mapped to this ${PRODUCT_NAME} user`);
  }
  return identity.externalUser;
}

async function requireRoutingAccess(auth: AgentAuthContext, entity: ExternalEntity) {
  const permission = entity.type === "schedule" ? "project:admin" : `${entity.type}:read` as const;
  if (!auth.permissions.includes(permission)) throw new Error(`Missing permission: ${permission}`);
  await requireEntityAccess(auth, entity.type, entity.uuid, "editor");
}

function routeFor(auth: AgentAuthContext, entity: ExternalEntity) {
  return {
    companyUuid: auth.companyUuid,
    agentUuid: auth.actorUuid,
    entityType: entity.type,
    entityUuid: entity.uuid,
  };
}

/** `markdown` may mention people of the platform. */
export async function postExternal(
  provider: ExternalChannelProvider,
  auth: AgentAuthContext,
  destination: SendRequest["destination"],
  markdown: string,
  audit: ExternalAudit,
) {
  const { entity } = audit;
  if (entity) await requireRoutingAccess(auth, entity);
  const { directMessageThreads, sendReceipts, maxTextLength } = provider.capabilities;
  const message = provider.text.body(markdown, { mentions: true });
  const text = withAuthor(provider, auth.agentName, message);
  if (text.length > maxTextLength) {
    const limit = maxTextLength - (text.length - message.length);
    throw new Error(`The text is too long. ${providerModule(provider.id).displayName} accepts at most ${limit} characters here, `
      + `and this text has ${message.length} in its markup.`);
  }
  if ("thread" in destination && destination.thread && !directMessageThreads && await provider.isDirectMessage(destination.channel)) {
    destination = { channel: destination.channel };
  }
  const thread = "thread" in destination ? destination.thread : undefined;
  if ("user" in destination) {
    destination = { channel: await provider.openDirectMessage(destination.user, { reportOutboundFailure: true }) };
    audit.channel = destination.channel;
  }
  // Persist the recovery key before the platform can accept a linked reply.
  const receipt = entity && thread && "channel" in destination && sendReceipts
    ? await prisma.externalOutboundReceipt.create({
      data: {
        provider: provider.id, channel: destination.channel, thread,
        ...routeFor(auth, entity), nextAttemptAt: new Date(),
      },
      select: { uuid: true },
    })
    : undefined;
  const sent = await provider.send({
    destination,
    text,
    displayName: auth.agentName,
    iconUrl: agentIconUrl(auth.agentName),
    sendId: receipt?.uuid,
    route: { agentUuid: auth.actorUuid, entityType: entity?.type, entityUuid: entity?.uuid },
  }).catch(async error => {
    if (receipt && wasRejected(provider, error)) {
      await prisma.externalOutboundReceipt.deleteMany({
        where: { uuid: receipt.uuid, provider: provider.id, companyUuid: auth.companyUuid },
      }).catch(() => log.warn({ receiptUuid: receipt.uuid }, "Could not clear the rejected outbound receipt"));
    }
    throw error;
  });
  Object.assign(audit, { channel: sent.channel, ts: sent.ts });

  try {
    await prisma.$transaction(async tx => {
      await storeOutboundPost(tx, {
        provider: provider.id,
        channel: sent.channel,
        ts: sent.ts,
        thread: thread ?? null,
        companyUuid: auth.companyUuid,
        agentUuid: auth.actorUuid,
        entityType: entity?.type ?? null,
        entityUuid: entity?.uuid ?? null,
      }, receipt?.uuid);
      await recordLaterParts(tx, provider.id, sent);
    });
  } catch {
    throw new Error(`Message already sent to ${sent.channel} at ${sent.ts}, but ${PRODUCT_NAME} could not record it`);
  }

  // A permalink lookup failure must not turn an already completed send into a retry.
  audit.permalink = await provider.permalink(sent.channel, sent.ts).catch(() => null);
  return { channel: sent.channel, messageId: sent.ts, permalink: audit.permalink };
}

export async function readExternal(provider: ExternalChannelProvider, request: ReadRequest, audit: ExternalAudit) {
  const page = await provider.read(request);
  const representative = page.messages.find(message => message.ts === request.thread) ?? page.messages[0];
  audit.ts ??= representative?.ts ?? null;
  const messages = await Promise.all(page.messages.map(async message => {
    const permalink = await provider.permalink(message.channel, message.ts);
    if (message.ts === audit.ts) audit.permalink = permalink;
    return {
      channel: message.channel,
      messageId: message.ts,
      thread: message.thread ?? null,
      replyCount: message.replyCount ?? null,
      author: {
        userId: message.user ?? null,
        botId: message.botId ?? null,
        displayName: message.authorName ?? null,
      },
      text: message.text,
      permalink,
    };
  }));
  return { messages, cursor: page.cursor ?? null };
}

export async function subscribeExternal(
  provider: ExternalChannelProvider,
  auth: AgentAuthContext,
  channel: string,
  thread: string,
  entity: ExternalEntity,
  audit: ExternalAudit,
) {
  await requireRoutingAccess(auth, entity);
  const page = await provider.read({ channel, thread, limit: 1 });
  if (!page.messages.some(message => message.ts === thread && !message.thread)) {
    throw new Error("The thread root was not found. Set thread to the ID of the message that starts the thread");
  }
  await provider.subscribe({ channel, thread, route: routeFor(auth, entity) });
  audit.permalink = await provider.permalink(channel, thread).catch(() => null);
  return { channel, messageId: thread, permalink: audit.permalink };
}
