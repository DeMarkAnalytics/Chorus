import type { ExternalUserNotice } from "@/generated/prisma/client";
import { prisma, type ExtendedTransactionClient } from "@/lib/prisma";
import { storeExternalCommentInTx } from "@/services/comment.service";
import { storeNotificationInTx } from "@/services/notification.service";
import { escapeMentions } from "@/lib/mention-format";
import { canActorAccessProject, resolveEntityProjectUuid } from "@/services/project-access.service";
import { findNotice, isDm, recordQuestion } from "./admin-thread";
import { recordNotice } from "./notice-thread";
import { InboundQueue, type InboundDelivery, type InboundHandler } from "./inbound";
import type { ExternalChannelProvider, SubscriptionRoute } from "./provider";
import { noticeReplyFeedback } from "./relay-message";
import { slackCompanyUuid, slackSettings } from "./slack-settings";

const EXTERNAL_ACTOR_KIND = "external_comms";
const actorName = "External comms";
export const DEPLOY_REMINDER = "Not a deploy approval. Use the designated deployment approval process.";
const entityTypes = ["task", "idea", "proposal", "document", "schedule"] as const;
type EntityType = typeof entityTypes[number];
type Db = ExtendedTransactionClient;
type Target = {
  type: EntityType;
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  title: string;
  isDeploy: boolean;
  assigneeUuid?: string | null;
  assigneeType?: string | null;
};
type Agent = { uuid: string; name: string };

function isEntityType(value: string): value is EntityType {
  return entityTypes.some(type => type === value);
}

export async function findTarget(db: Db, type: string, uuid: string, companyUuid?: string): Promise<Target | null> {
  if (!isEntityType(type)) return null;
  const where = { uuid, companyUuid };
  const select = { uuid: true, title: true, companyUuid: true, projectUuid: true } as const;
  switch (type) {
    case "task": {
      const row = await db.task.findFirst({ where, select: { ...select, isDeploy: true, assigneeUuid: true, assigneeType: true } });
      return row && { ...row, type };
    }
    case "schedule": {
      const row = await db.schedule.findFirst({
        where, select: { uuid: true, name: true, companyUuid: true, projectUuid: true, isDeploy: true, assigneeUuid: true },
      });
      return row && { ...row, title: row.name, type, assigneeType: "agent" };
    }
    default: {
      const row = type === "idea" ? await db.idea.findFirst({ where, select: { ...select, assigneeUuid: true, assigneeType: true } })
        : type === "proposal" ? await db.proposal.findFirst({ where, select })
        : await db.document.findFirst({ where, select });
      return row && { ...row, type, isDeploy: false };
    }
  }
}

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

function configuredDmTarget(db: Db) {
  const [type, uuid, extra] = (slackSettings().defaultDmEntity ?? "").split(":");
  const companyUuid = slackCompanyUuid();
  return uuid && extra === undefined ? findTarget(db, type, uuid, companyUuid) : Promise.resolve(null);
}

export async function configuredSlackCompany(db: Db = prisma) {
  return slackCompanyUuid() || (await configuredDmTarget(db))?.companyUuid;
}

// The workspace the deployment binds to apart from the saved row: the env company, else the company of the default DM entity (env or saved). Ownership checks use it.
export async function boundSlackCompany(db: Db = prisma) {
  return process.env.EXTERNAL_COMMS_SLACK_COMPANY_UUID || (await configuredDmTarget(db))?.companyUuid;
}

export async function hasSlackWorkspace(companyUuid: string, db: Db = prisma) {
  return await configuredSlackCompany(db) === companyUuid;
}

export async function requireSlackWorkspace(companyUuid: string) {
  if (!await hasSlackWorkspace(companyUuid)) {
    throw new Error("Slack external communications is unavailable in this workspace");
  }
}

async function defaultRoute(db: Db, event: InboundDelivery) {
  const target = await configuredDmTarget(db);
  if (!target) return null;
  const { provider, message } = event;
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
// Recover the original routing from persisted mentions, never from the Slack message text.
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
  const companyUuid = await configuredSlackCompany(db);
  const thread = message.thread!;
  const { channel } = message;
  const where = { provider, channel, thread };
  if (!companyUuid) return { matched: false, expired: false, groups: [], inNotice: false, notice: null };
  const findRoot = () => db.externalPost.findUnique({
    where: { provider_channel_ts: { provider, channel, ts: thread }, companyUuid },
    select: { companyUuid: true, agentUuid: true, entityType: true, entityUuid: true, createdAt: true },
  });
  const [foundRoot, conversation, subscriptions] = await Promise.all([
    findRoot(),
    db.externalConversation.findUnique({ where: { provider_channel_thread: where } }),
    db.externalThreadSubscription.findMany({ where: { ...where, companyUuid } }),
  ]);
  // Read last: the sender commits the root post and the notice together, so a post seen above has its notice here.
  let notice = await findNotice(db, where);
  let inNotice = Boolean(notice);
  // Both may have been committed since the first read.
  const root = foundRoot ?? (notice && await findRoot());
  const cutoff = +event.receivedAt - quietWindowMs;
  const active = (at: Date | null | undefined) => at != null && +at >= cutoff;
  const routes: SubscriptionRoute[] = [];
  // The root still defines approval scope when a newer subscription keeps an old thread active.
  let rootEntity = root?.entityType && root.entityUuid
    ? JSON.stringify([root.companyUuid, root.entityType, root.entityUuid])
    : null;
  if (root?.entityType && root.entityUuid && (active(root.createdAt) || active(conversation?.lastActivityAt))) {
    routes.push({ ...root, entityType: root.entityType, entityUuid: root.entityUuid });
  }
  for (const subscription of subscriptions) {
    if (active(subscription.subscribedAt) || active(conversation?.lastActivityAt)) routes.push(subscription);
  }
  const question = !root && isDm(message) && message.user
    ? await db.externalInboundEvent.findUnique({
      where: {
        provider_channel_ts: { provider, channel, ts: thread }, status: "delivered", thread: "",
        message: { path: ["user"], equals: message.user },
      },
      select: { originalAt: true, commentUuids: true },
    }) : null;
  const activeSubscriptions = question ? [...routes] : [];
  if (question?.commentUuids.length && (active(question.originalAt) || active(conversation?.lastActivityAt))) {
    routes.push(...await questionRoutes(db, companyUuid, question.commentUuids));
  }
  let routeLookupFailed = false;
  if (!root && !notice && !question && adapter.ownThreadRoute && +event.receivedAt - Number(thread) * 1_000 <= quietWindowMs) {
    const metadata = await adapter.ownThreadRoute({ channel, thread }).catch(error => {
      // Known subscriptions still receive the reply, but uncertain root metadata cannot authorize it.
      if (!routes.length) throw error;
      routeLookupFailed = true;
      return undefined;
    });
    if (metadata && "noticeUuid" in metadata) {
      notice = await db.externalUserNotice.findFirst({ where: { uuid: metadata.noticeUuid, provider, companyUuid } });
      // The reply proves that the message was sent. Record it unless the sender just did, and route from that record.
      if (notice) await recordNotice(db, notice, { channel, ts: thread });
      if (await findNotice(db, where)) return threadRoutes(db, event, quietWindowMs, adapter);
      inNotice = true;
    } else if (metadata) {
      routes.push({ ...metadata, companyUuid });
      rootEntity = JSON.stringify([companyUuid, metadata.entityType, metadata.entityUuid]);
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
  if (!rootEntity && !routeLookupFailed && grouped.size === 1) {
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
    mentions, age, info.note, info.notice && noticeNote(info.notice), quote,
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
  if (info.adminMapped && isDm(event.message) && agents.length && !info.inNotice) {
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

function noticeNote({ kind, refKey }: ExternalUserNotice) {
  const message = kind === "approval_request" ? "the Slack message for approval request " + refKey : "the daily Slack summary of approval requests";
  return "Reply to " + message + ". It does not answer a request.";
}

export function createInboundRouter(provider: ExternalChannelProvider, quietWindow: number | (() => number)): InboundHandler {
  return async (event, db) => {
    const { message } = event;
    const inDm = isDm(message);
    const windowMs = typeof quietWindow === "function" ? quietWindow() : quietWindow;
    const thread = message.thread ? await threadRoutes(db, event, windowMs, provider) : null;
    const pointer = thread?.inNotice && noticeReplyFeedback();
    const failure = { thread: message.thread, text: [":x: Couldn't send that to Chorus.", pointer].filter(Boolean).join(" ") };
    const direct = !thread?.matched && inDm ? await defaultRoute(db, event) : null;
    if (!thread?.groups.length && !direct) {
      return { countAsActivity: false, feedback: thread?.matched || inDm ? failure : undefined };
    }
    const [permalink, displayName] = await Promise.all([
      provider.permalink(message.channel, message.ts).catch(() => null),
      message.user && provider.userDisplayName?.(message.user).catch(() => undefined),
    ]);
    let deploy = false;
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
      deploy ||= target.isDeploy;
    }
    if (!deliveries.length) return { countAsActivity: false, feedback: failure };
    const feedback = [pointer, deploy && DEPLOY_REMINDER].filter(Boolean).join("\n");
    return {
      // A fallback DM does not renew expired subscriptions on its old thread.
      countAsActivity: !thread?.expired,
      // The worker took its reconnect snapshot before recovering this question from DM history.
      replay: event.late && !message.thread && direct?.identity?.workspaceAdmin && direct.agents.length
        && +message.originalAt >= +event.receivedAt - windowMs
        ? { channel: message.channel, thread: message.ts } : undefined,
      commentUuids: deliveries.map(delivery => delivery.uuid),
      publish: async () => { await Promise.all(deliveries.map(delivery => delivery.publish())); },
      feedback: feedback ? { thread: message.thread ?? message.ts, text: feedback } : undefined,
    };
  };
}
