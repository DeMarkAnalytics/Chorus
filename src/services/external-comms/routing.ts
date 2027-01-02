import type { ExternalUserNotice } from "@/generated/prisma/client";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { storeExternalCommentInTx } from "@/services/comment.service";
import { storeNotificationInTx } from "@/services/notification.service";
import { PRODUCT_NAME } from "@/lib/brand";
import { escapeMentions } from "@/lib/mention-format";
import { canActorAccessProject, resolveEntityProjectUuid } from "@/services/project-access.service";
import { findNotice, recordQuestion } from "./admin-thread";
import { recordNotice } from "./notice-thread";
import { messageConversations, threadMessage } from "./message-parts";
import { InboundQueue, type InboundDelivery, type InboundHandler } from "./inbound";
import { EXTERNAL_ACTOR_KIND, findSent, type ExternalChannelProvider, type SubscriptionRoute } from "./provider";
import { noticeReplyFeedback, withinLimit } from "./relay-message";
import { providerCompanyUuid, providerModule } from "./registry";
import { defaultDmTarget, findTarget, type Target } from "./targets";

const actorName = "External comms";
/** For the agent that reads the comment. People get `deployNote`. */
const DEPLOY_REMINDER = "Not a deploy approval. Use the designated deployment approval process.";
type Db = ExtendedTransactionClient;
type Agent = { uuid: string; name: string };

async function resolveIdentity(db: Db, provider: string, companyUuid: string, user: string | undefined) {
  if (!user) return null;
  const identity = await db.externalUserIdentity.findUnique({
    where: { provider_companyUuid_externalUser: { provider, companyUuid, externalUser: user } },
    select: { userUuid: true },
  });
  return identity && db.user.findFirst({
    where: { uuid: identity.userUuid, companyUuid, status: "active", deletedAt: null },
    select: { uuid: true, name: true, workspaceAdmin: true },
  });
}

async function canReceive(db: Db, target: Target, uuid: string) {
  return canActorAccessProject(target.companyUuid, { type: "agent", uuid }, target.projectUuid, "viewer", db);
}

/** The workspace a provider serves, also when only its default DM entity says which one. */
export async function configuredCompany(provider: string, db: Db = prisma) {
  return providerCompanyUuid(provider) || (await defaultDmTarget(providerModule(provider), db))?.companyUuid;
}

export async function servesWorkspace(provider: string, companyUuid: string, db: Db = prisma) {
  return await configuredCompany(provider, db) === companyUuid;
}

export async function requireWorkspace(provider: string, companyUuid: string) {
  if (!await servesWorkspace(provider, companyUuid)) {
    throw new Error(`${providerModule(provider).displayName} external communications is unavailable in this workspace`);
  }
}

async function defaultRoute(db: Db, event: InboundDelivery) {
  const { provider, message } = event;
  const target = await defaultDmTarget(providerModule(provider), db);
  if (!target) return null;
  const identity = await resolveIdentity(db, provider, target.companyUuid, message.user);
  const prefix = /^([\p{L}\p{N}_. -]{1,60}):\s*/u.exec(message.text);
  const text = message.text;
  let note: string | undefined;
  if (identity?.workspaceAdmin && prefix) {
    const requested = prefix[1].trim();
    const candidates = await db.agent.findMany({
      where: { companyUuid: target.companyUuid, builtInKind: null, name: { equals: requested, mode: "insensitive" } },
      select: { uuid: true, name: true }, take: 2,
    });
    if (candidates.length === 1 && await canReceive(db, target, candidates[0].uuid)) {
      return { target, agents: candidates, text: text.slice(prefix[0].length), identity };
    }
    note = 'Agent "' + requested + '" could not be resolved. Using the default destination.';
  }
  let agentUuid = target.assigneeType === "agent" ? target.assigneeUuid : undefined;
  if (target.assigneeType === "agent_instance" && target.assigneeUuid) {
    const row = await db.agentInstance.findFirst({
      where: { uuid: target.assigneeUuid, companyUuid: target.companyUuid }, select: { agentUuid: true },
    });
    agentUuid = row?.agentUuid;
  }
  const agent = agentUuid && await db.agent.findFirst({
    where: { uuid: agentUuid, companyUuid: target.companyUuid, builtInKind: null },
    select: { uuid: true, name: true },
  });
  const agents = agent && await canReceive(db, target, agent.uuid) ? [agent] : [];
  return { target, agents, text, note, identity };
}

// A named question can receive replies before any outbound post has subscribed the agent.
// Recover the original routing from persisted mentions, never from the message text.
async function questionRoutes(db: Db, companyUuid: string, commentUuids: string[]): Promise<SubscriptionRoute[]> {
  const [comments, mentions] = await Promise.all([
    db.comment.findMany({
      where: { companyUuid, uuid: { in: commentUuids } },
      select: { uuid: true, targetType: true, targetUuid: true },
    }),
    db.mention.findMany({
      where: { companyUuid, sourceType: "comment", sourceUuid: { in: commentUuids }, mentionedType: "agent" },
      select: { sourceUuid: true, mentionedUuid: true },
    }),
  ]);
  return comments.flatMap(comment => mentions.filter(mention => mention.sourceUuid === comment.uuid).map(mention => ({
    companyUuid, agentUuid: mention.mentionedUuid, entityType: comment.targetType, entityUuid: comment.targetUuid,
  })));
}

interface ThreadRoutes {
  matched: boolean;
  expired: boolean;
  groups: { target: Target; agents: Agent[]; approvalTarget: boolean }[];
  /** Set when a user notice started the thread. `notice` is null if this database has no record of it. */
  inNotice: boolean;
  notice: ExternalUserNotice | null;
}

async function threadRoutes(
  db: Db, event: InboundDelivery, quietWindowMs: number, adapter: ExternalChannelProvider,
): Promise<ThreadRoutes> {
  const { provider, message } = event;
  const companyUuid = await configuredCompany(provider, db);
  const thread = message.thread!;
  const { channel } = message;
  const where = { provider, channel, thread };
  if (!companyUuid) return { matched: false, expired: false, groups: [], inNotice: false, notice: null };
  const findRoot = async () => db.externalPost.findUnique({
    where: { provider_channel_ts: { provider, channel, ts: await threadMessage(db, where) }, companyUuid },
    select: { companyUuid: true, agentUuid: true, entityType: true, entityUuid: true, createdAt: true },
  });
  const conversations = await messageConversations(db, where);
  const [foundRoot, subscriptions] = await Promise.all([
    findRoot(),
    db.externalThreadSubscription.findMany({
      where: { provider, channel, thread: { in: [thread, ...conversations.map(conversation => conversation.thread)] }, companyUuid },
    }),
  ]);
  // Read last: the sender commits the root post and the notice together, so a post seen above has its notice here.
  let notice = await findNotice(db, where);
  let inNotice = Boolean(notice);
  // Both may have been committed since the first read.
  const root = foundRoot ?? (notice && await findRoot());
  const cutoff = +event.receivedAt - quietWindowMs;
  const active = (at: Date | null | undefined) => at != null && +at >= cutoff;
  const inUse = conversations.some(({ lastActivityAt }) => active(lastActivityAt));
  const routes: SubscriptionRoute[] = [];
  // The root still defines approval scope when a newer subscription keeps an old thread active.
  let rootEntity = root?.entityType && root.entityUuid
    ? JSON.stringify([root.companyUuid, root.entityType, root.entityUuid])
    : null;
  if (root?.entityType && root.entityUuid && (active(root.createdAt) || inUse)) {
    routes.push({ ...root, entityType: root.entityType, entityUuid: root.entityUuid });
  }
  for (const subscription of subscriptions) {
    if (active(subscription.subscribedAt) || inUse) routes.push(subscription);
  }
  const question = !root && message.directMessage && message.user
    ? await db.externalInboundEvent.findUnique({
      where: {
        provider_channel_ts: { provider, channel, ts: thread }, status: "delivered", thread: "",
        message: { path: ["user"], equals: message.user },
      },
      select: { originalAt: true, commentUuids: true },
    }) : null;
  const activeSubscriptions = question ? [...routes] : [];
  if (question?.commentUuids.length && (active(question.originalAt) || inUse)) {
    routes.push(...await questionRoutes(db, companyUuid, question.commentUuids));
  }
  let rootUncertain = false;
  const recent = active(adapter.messageTime(thread));
  // A direct message can be a notice, which stays one however old it is.
  if (!root && !notice && !question && adapter.ownThreadRoute && (recent || message.directMessage)) {
    // Known subscriptions still receive the reply when a lookup fails.
    const failed = (error: unknown) => { if (!routes.length) throw error; };
    const metadata = await adapter.ownThreadRoute({ channel, thread }).catch(error => {
      failed(error);
      // Uncertain root metadata cannot authorize it.
      rootUncertain = true;
    });
    if (metadata && "sendId" in metadata) {
      notice = await db.externalUserNotice.findFirst({ where: { uuid: metadata.sendId, provider, companyUuid } });
      // The reply proves that the message was sent. Record it unless the sender just did, and route from that record.
      if (notice?.ts === null) {
        // The reply can be under a later part.
        const found = adapter.findRelayedMessage
          ? findSent(adapter, { channel, sendId: notice.uuid, since: adapter.messageTime(thread) }) : Promise.resolve(undefined);
        const sent = await found.then(message => message ?? { channel, ts: thread }).catch(failed);
        if (sent) await recordNotice(db, notice, sent);
      }
      if (await findNotice(db, where)) return threadRoutes(db, event, quietWindowMs, adapter);
      inNotice = true;
    } else if (metadata) {
      const { entityType, entityUuid } = metadata;
      if (recent) {
        routes.push({ ...metadata, companyUuid });
        rootEntity = JSON.stringify([companyUuid, entityType, entityUuid]);
      } else {
        // An old one gets no replies, but they cannot approve another item instead.
        rootUncertain = routes.some(route => route.entityType !== entityType || route.entityUuid !== entityUuid);
      }
    }
  }
  const grouped = new Map<string, { target: Target; agents: Agent[] }>();
  for (const route of routes) {
    const key = JSON.stringify([route.companyUuid, route.entityType, route.entityUuid]);
    let group = grouped.get(key);
    if (!group) {
      const target = await findTarget(db, route.entityType, route.entityUuid, route.companyUuid);
      if (!target) continue;
      group = { target, agents: [] };
      grouped.set(key, group);
    }
    if (group.agents.some(agent => agent.uuid === route.agentUuid)) continue;
    const agent = await db.agent.findFirst({
      where: { uuid: route.agentUuid, companyUuid: route.companyUuid, builtInKind: null },
      select: { uuid: true, name: true },
    });
    if (agent && await canReceive(db, group.target, agent.uuid)) group.agents.push(agent);
  }
  let approvalEntity = rootEntity;
  if (!rootEntity && !rootUncertain && grouped.size === 1) {
    const [[key, { target }]] = grouped;
    if (!question) {
      approvalEntity = key;
    } else {
      // A subscription at drain time may postdate this follow-up. Only a prior linked
      // answer for the surviving item can make the reply eligible for approval.
      const agentUuids = activeSubscriptions
        .filter(route => route.entityType === target.type && route.entityUuid === target.uuid)
        .map(route => route.agentUuid);
      if (agentUuids.length && await db.externalPost.findFirst({
        where: {
          ...where, companyUuid, entityType: target.type, entityUuid: target.uuid,
          agentUuid: { in: agentUuids }, ts: { gt: thread, lt: message.ts },
        },
        select: { ts: true },
      })) approvalEntity = key;
    }
  }
  return {
    matched: routes.length > 0,
    expired: !routes.length && Boolean((root?.entityType && root.entityUuid) || subscriptions.length || question),
    groups: [...grouped.entries()]
      .filter(([, group]) => group.agents.length > 0)
      .map(([key, group]) => ({ ...group, approvalTarget: !inNotice && key === approvalEntity })),
    inNotice,
    notice,
  };
}

function externalText(text: string) {
  return escapeMentions(text).replace(/[\r\n]+/g, "\n");
}

export function ageLabel(ms: number) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? " day ago" : " days ago");
}

async function storeDelivery(db: Db, event: InboundDelivery, target: Target, agents: Agent[],
  info: { text: string; permalink: string | null; displayName?: string; adminMapped: boolean; routedReply: boolean; note?: string; inNotice?: boolean; notice?: ExternalUserNotice | null }) {
  const { companyUuid, projectUuid, uuid: targetUuid, type: targetType, title, isDeploy } = target;
  if (!await resolveEntityProjectUuid(companyUuid, targetType, targetUuid, db)) return;
  const project = await db.project.findFirst({ where: { uuid: projectUuid, companyUuid }, select: { name: true } });
  if (!project) return;
  const actor = await db.agent.upsert({
    where: { companyUuid_builtInKind: { companyUuid, builtInKind: EXTERNAL_ACTOR_KIND } },
    create: { companyUuid, name: actorName, roles: [], builtInKind: EXTERNAL_ACTOR_KIND },
    update: {},
    select: { uuid: true },
  });
  const marker = {
    provider: event.provider,
    externalUserId: event.message.user ?? null,
    externalUserName: info.displayName ?? null,
    adminMapped: info.adminMapped,
    late: event.late,
    originalAt: event.message.originalAt.toISOString(),
    permalink: info.permalink,
    isDeploy,
    approvalEligible: info.routedReply && info.adminMapped && !isDeploy,
  };
  const age = event.late ? '**Late external message, sent ' + ageLabel(Date.now() - +event.message.originalAt) + '.**' : "";
  const mentions = agents.map(agent => '@[' + agent.name.replace(/[\]\r\n]/g, "") + '](agent:' + agent.uuid + ')').join(" ");
  const quote = externalText(info.text).split("\n").map(line => "> " + line).join("\n");
  const content = [
    mentions, age, info.note, info.notice && noticeNote(info.notice, event.provider), quote,
    info.permalink ? '[View original message](' + info.permalink + ')' : "",
    isDeploy ? DEPLOY_REMINDER : "",
    "~~~external-comms\n" + JSON.stringify(marker).replace(/~/g, "\\u007e") + "\n~~~",
  ].filter(Boolean).join("\n\n");
  const comment = await storeExternalCommentInTx(db, {
    companyUuid, targetType, targetUuid, content, authorType: "agent", authorUuid: actor.uuid,
  }, projectUuid);
  if (agents.length) {
    await db.mention.createMany({ data: agents.map(agent => ({
      companyUuid, sourceType: "comment", sourceUuid: comment.uuid, mentionedType: "agent", mentionedUuid: agent.uuid,
      actorType: "agent", actorUuid: actor.uuid,
    })) });
  }
  // A notice thread must not become the agent's comment thread: an approval given there would not count.
  if (info.adminMapped && event.message.directMessage && agents.length && !info.inNotice) {
    if (!event.message.thread) {
      // Replay unanswered threads on reconnect without creating an approval-bearing route.
      await new InboundQueue(event.provider).subscribe({
        channel: event.message.channel, thread: event.message.ts,
      }, db, event.message.originalAt);
    }
    for (const agent of agents) {
      await recordQuestion(db, event, { companyUuid, agentUuid: agent.uuid, entityType: targetType, entityUuid: targetUuid });
    }
  }
  const notifications = await Promise.all(agents.map(agent => storeNotificationInTx(db, {
    companyUuid, projectUuid, projectName: project.name,
    entityType: targetType, entityUuid: targetUuid, entityTitle: title,
    recipientType: "agent", recipientUuid: agent.uuid,
    actorType: "agent", actorUuid: actor.uuid, actorName,
    action: "mentioned", message: actorName + " mentioned you in an external reply.",
  }, true)));
  return {
    uuid: comment.uuid,
    publish: async () => {
      comment.publish();
      await Promise.all(notifications.map(notification => notification?.publish()));
    },
  };
}

function noticeNote({ kind, refKey }: ExternalUserNotice, provider: string) {
  const { displayName } = providerModule(provider);
  if (kind === "pull_request_ready") return "Reply to the " + displayName + " message about a pull request that can be merged. It does not approve or merge anything.";
  const message = kind === "approval_request" ? "the " + displayName + " message for approval request " + refKey
    : "the daily " + displayName + " summary of approval requests";
  return "Reply to " + message + ". It does not answer a request.";
}

export function createInboundRouter(provider: ExternalChannelProvider, quietWindow: number | (() => number)): InboundHandler {
  return async (event, db) => {
    const { message } = event;
    const inDm = message.directMessage;
    const threaded = !inDm || provider.capabilities.directMessageThreads;
    const windowMs = typeof quietWindow === "function" ? quietWindow() : quietWindow;
    const thread = message.thread ? await threadRoutes(db, event, windowMs, provider) : null;
    const pointer = thread?.inNotice && noticeReplyFeedback(provider.text);
    const failure = { thread: threaded ? message.thread : undefined, text: withinLimit(provider, [provider.text.errorMark + " Couldn't send that to " + PRODUCT_NAME + ".", pointer].filter(Boolean).join(" ")) };
    const direct = !thread?.matched && inDm ? await defaultRoute(db, event) : null;
    if (!thread?.groups.length && !direct) {
      return { countAsActivity: false, feedback: thread?.matched || inDm ? failure : undefined };
    }
    const [permalink, displayName] = await Promise.all([
      provider.permalink(message.channel, message.ts).catch(() => null),
      message.user && provider.userDisplayName?.(message.user).catch(() => undefined),
    ]);
    const deliveries: Array<{ uuid: string; publish: () => Promise<void> }> = [];
    for (const group of direct ? [direct] : thread?.groups ?? []) {
      const { target, agents } = group;
      const identity = direct ? direct.identity : await resolveIdentity(db, event.provider, target.companyUuid, message.user);
      const senderMayApprove = identity?.workspaceAdmin === true && "approvalTarget" in group && group.approvalTarget === true
        && await canActorAccessProject(target.companyUuid, { type: "user", uuid: identity.uuid }, target.projectUuid, "viewer", db);
      const delivery = await storeDelivery(db, event, target, agents, {
        text: direct?.text ?? message.text,
        permalink,
        displayName: displayName || identity?.name || message.user,
        adminMapped: identity?.workspaceAdmin === true,
        routedReply: senderMayApprove,
        note: direct?.note,
        inNotice: thread?.inNotice,
        notice: thread?.notice,
      });
      if (!delivery) continue;
      deliveries.push(delivery);
    }
    if (!deliveries.length) return { countAsActivity: false, feedback: failure };
    return {
      // A fallback DM does not renew expired subscriptions on its old thread.
      countAsActivity: !thread?.expired,
      // The worker took its reconnect snapshot before recovering this question from DM history.
      replay: event.late && !message.thread && direct?.identity?.workspaceAdmin && direct.agents.length
        && +message.originalAt >= +event.receivedAt - windowMs
        ? { channel: message.channel, thread: message.ts } : undefined,
      commentUuids: deliveries.map(delivery => delivery.uuid),
      publish: async () => { await Promise.all(deliveries.map(delivery => delivery.publish())); },
      feedback: pointer ? { thread: threaded ? message.thread ?? message.ts : undefined, text: withinLimit(provider, pointer) } : undefined,
    };
  };
}
