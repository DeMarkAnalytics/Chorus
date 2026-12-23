import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { canActorAccessProject, requireEntityAccess, resolveEntityProjectUuid } from "@/services/project-access.service";
import type { AgentAuthContext } from "@/types/auth";
import { agentIcon } from "./agent-icon";
import { externalProviders } from "./index";
import { storeOutboundPost } from "./outbound-receipts";
import type { ExternalChannelProvider, ReadRequest, SendRequest } from "./provider";
import {
  CHANNEL_MESSAGE_LENGTH, SLACK_TEXT_LIMIT, SlackPostTooLongError, refuseLargeTables, requireSlackLength, slackText, type SlackPostInfo,
} from "./slack-format";
import { slackSettings } from "./slack-settings";

const log = logger.child({ module: "external-comms.outbound" });

export const externalEntityTypes = ["idea", "proposal", "task", "document", "schedule"] as const;
export interface ExternalEntity {
  type: typeof externalEntityTypes[number];
  uuid: string;
}

export interface ExternalAudit {
  channel: string | null;
  ts: string | null;
  permalink: string | null;
  entity: ExternalEntity | null;
}

export function slackOutboundProvider(): ExternalChannelProvider {
  if (!slackSettings().enabled) {
    throw new Error("Slack external communications is disabled");
  }
  const provider = externalProviders.get("slack");
  if (!provider) throw new Error("Slack external communications is enabled but unavailable");
  return provider;
}

export async function requireSlackDmAccess(provider: ExternalChannelProvider, auth: AgentAuthContext, channel: string, thread?: string) {
  if (thread) {
    const root = await prisma.externalPost.findUnique({
      where: { provider_channel_ts: { provider: provider.id, channel, ts: thread } },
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
  throw new Error("This Slack DM is outside the calling agent's access");
}

export async function resolveSlackRecipient(provider: ExternalChannelProvider, auth: AgentAuthContext,
  recipient: { slackUserId: string } | { chorusUserUuid: string }): Promise<string> {
  if ("slackUserId" in recipient) return recipient.slackUserId;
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
    throw new Error("No Slack user is mapped to this Chorus user");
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

const TOO_LONG_ADVICE = "Nothing was sent. Shorten the text, or post it in Chorus and send a link to it.";

function formatPost(destination: SendRequest["destination"], markdown: string): SlackPostInfo & { text: string } {
  const isDm = "user" in destination || destination.channel.startsWith("D");
  const limit = isDm ? slackSettings().maxMessageLength : CHANNEL_MESSAGE_LENGTH;
  const length = requireSlackLength(markdown, limit, TOO_LONG_ADVICE);
  refuseLargeTables(markdown);
  const text = slackText(markdown, { keepTokens: true });
  if (text.length > SLACK_TEXT_LIMIT) {
    throw new SlackPostTooLongError(
      `This Slack message has ${text.length} characters with its link addresses, and Slack splits it after ${SLACK_TEXT_LIMIT}.`,
      TOO_LONG_ADVICE, { length, limit },
    );
  }
  return { text, length, limit, changes: [] };
}

export async function postExternal(
  provider: ExternalChannelProvider,
  auth: AgentAuthContext,
  destination: SendRequest["destination"],
  message: string,
  audit: ExternalAudit,
) {
  const { entity } = audit;
  const { text, ...info } = formatPost(destination, message);
  if (entity) await requireRoutingAccess(auth, entity);
  const thread = "thread" in destination ? destination.thread : undefined;
  if ("user" in destination) {
    destination = { channel: await provider.openDirectMessage(destination.user, { reportOutboundFailure: true }) };
    audit.channel = destination.channel;
  }
  // Persist the recovery key before Slack can accept a linked reply.
  const receipt = entity && thread && "channel" in destination && provider.findRelayedMessage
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
    ...agentIcon(auth.agentName),
    metadata: {
      type: "chorus_post",
      payload: {
        agentUuid: auth.actorUuid,
        entityType: entity?.type ?? "",
        entityUuid: entity?.uuid ?? "",
        ...(receipt && { relayUuid: receipt.uuid }),
      },
    },
  }).catch(async error => {
    if (receipt && provider.isDefinitiveSendRejection?.(error)) {
      await prisma.externalOutboundReceipt.deleteMany({
        where: { uuid: receipt.uuid, provider: provider.id, companyUuid: auth.companyUuid },
      }).catch(() => log.warn({ receiptUuid: receipt.uuid }, "Could not clear the rejected outbound receipt"));
    }
    throw error;
  });
  Object.assign(audit, sent);

  try {
    await prisma.$transaction(tx => storeOutboundPost(tx, {
      provider: provider.id,
      ...sent,
      thread: thread ?? null,
      companyUuid: auth.companyUuid,
      agentUuid: auth.actorUuid,
      entityType: entity?.type ?? null,
      entityUuid: entity?.uuid ?? null,
    }, receipt?.uuid));
  } catch {
    throw new Error(`Message already sent to ${sent.channel} at ${sent.ts}, but Chorus could not record it`);
  }

  // A permalink lookup failure must not turn an already completed send into a retry.
  audit.permalink = await provider.permalink(sent.channel, sent.ts).catch(() => null);
  return { ...sent, permalink: audit.permalink, ...info };
}

export async function readExternal(provider: ExternalChannelProvider, request: ReadRequest, audit: ExternalAudit) {
  const page = await provider.read(request);
  const representative = page.messages.find(message => message.ts === request.thread) ?? page.messages[0];
  audit.ts ??= representative?.ts ?? null;
  const messages = await Promise.all(page.messages.map(async message => {
    const permalink = await provider.permalink(message.channel, message.ts);
    if (message.ts === audit.ts) audit.permalink = permalink;
    const { raw } = message;
    return {
      channel: message.channel,
      ts: message.ts,
      threadTs: message.thread ?? null,
      replyCount: typeof raw.reply_count === "number" ? raw.reply_count : null,
      author: {
        userId: message.user ?? null,
        botId: typeof raw.bot_id === "string" ? raw.bot_id : null,
        displayName: typeof raw.username === "string" ? raw.username : null,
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
) {
  await requireRoutingAccess(auth, entity);
  const page = await provider.read({ channel, thread, limit: 1 });
  if (!page.messages.some(message => message.ts === thread && !message.thread)) {
    throw new Error("The Slack thread root was not found at this timestamp");
  }
  await provider.subscribe({ channel, thread, route: routeFor(auth, entity) });
  return { channel, ts: thread };
}
