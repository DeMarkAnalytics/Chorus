import { prisma } from "@/lib/prisma";
import { requireEntityAccess } from "@/services/project-access.service";
import type { AgentAuthContext } from "@/types/auth";
import { externalProviders } from "./index";
import { InboundQueue } from "./inbound";
import type { ExternalChannelProvider, ReadRequest, SendRequest } from "./provider";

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
  if (process.env.EXTERNAL_COMMS_SLACK_ENABLED !== "true") {
    throw new Error("Slack external communications is disabled");
  }
  const provider = externalProviders.get("slack");
  if (!provider) throw new Error("Slack external communications is enabled but unavailable");
  return provider;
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

function agentIconUrl(name: string): string {
  const origin = process.env.NEXTAUTH_URL;
  if (!origin || new URL(origin).protocol !== "https:") {
    throw new Error("Set NEXTAUTH_URL to the public HTTPS Chorus URL so Slack can load agent icons");
  }
  const icon = new URL("/api/external-comms/avatar.png", origin);
  icon.searchParams.set("seed", name);
  return icon.href;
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

export async function postExternal(
  provider: ExternalChannelProvider,
  auth: AgentAuthContext,
  destination: SendRequest["destination"],
  message: string,
  audit: ExternalAudit,
) {
  const { entity } = audit;
  if (entity) await requireRoutingAccess(auth, entity);
  const iconUrl = agentIconUrl(auth.agentName);
  const thread = "thread" in destination ? destination.thread : undefined;
  if ("user" in destination) {
    destination = { channel: await provider.openDirectMessage(destination.user) };
    audit.channel = destination.channel;
  }
  const sent = await provider.send({
    destination,
    text: message,
    displayName: auth.agentName,
    iconUrl,
    metadata: {
      type: "chorus_post",
      payload: {
        agentUuid: auth.actorUuid,
        entityType: entity?.type ?? "",
        entityUuid: entity?.uuid ?? "",
      },
    },
  });
  Object.assign(audit, sent);

  try {
    await prisma.$transaction(async (tx) => {
      await tx.externalPost.create({
        data: {
          provider: provider.id,
          ...sent,
          thread,
          companyUuid: auth.companyUuid,
          agentUuid: auth.actorUuid,
          entityType: entity?.type,
          entityUuid: entity?.uuid,
        },
      });
      if (entity) {
        await new InboundQueue(provider.id).subscribe({
          channel: sent.channel,
          thread: thread ?? sent.ts,
          route: routeFor(auth, entity),
        }, tx);
      }
    });
  } catch {
    throw new Error(`Message already sent to ${sent.channel} at ${sent.ts}, but Chorus could not record it`);
  }

  // A permalink lookup failure must not turn an already completed send into a retry.
  audit.permalink = await provider.permalink(sent.channel, sent.ts).catch(() => null);
  return { ...sent, permalink: audit.permalink };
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
