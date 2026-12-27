import { prisma } from "@/lib/prisma";
import type { QuestionTargetType } from "@/types/question-round";
import { approvalTargetKey } from "./approval-request-target";
import { EXTERNAL_ACTOR_KIND } from "./external-comms/provider";
import { isFinishedGateTarget } from "./human-gate-rules";
import { loadIdeaTaskContexts } from "./idea-task-context.service";

const REACTION_ACTIONS = [
  "elaboration_answered", "elaboration_verified", "questions_answered", "approval_answered",
  "approved", "rejected_to_draft", "status_changed",
];

type Mention = {
  uuid: string;
  targetType: string;
  targetUuid: string;
  mentionedUuid: string;
  createdAt: Date;
};

export async function loadHumanMentions(companyUuid: string, agentUuid: string): Promise<Mention[]> {
  const mentions = await prisma.mention.findMany({
    where: { companyUuid, actorType: "agent", actorUuid: agentUuid, mentionedType: "user" },
    orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
    select: { uuid: true, sourceType: true, sourceUuid: true, mentionedUuid: true, createdAt: true },
  });
  const commentUuids = mentions.filter((m) => m.sourceType === "comment").map((m) => m.sourceUuid);
  const comments = commentUuids.length ? await prisma.comment.findMany({
    where: { companyUuid, uuid: { in: [...new Set(commentUuids)] }, authorType: "agent", authorUuid: agentUuid },
    select: { uuid: true, targetType: true, targetUuid: true },
  }) : [];
  const commentByUuid = new Map(comments.map((c) => [c.uuid, c]));
  return mentions.flatMap(({ sourceType, sourceUuid, ...mention }) => {
    if (sourceType === "comment") {
      const comment = commentByUuid.get(sourceUuid);
      return comment ? [{ ...mention, targetType: comment.targetType, targetUuid: comment.targetUuid }] : [];
    }
    return sourceType === "idea" || sourceType === "task"
      ? [{ ...mention, targetType: sourceType, targetUuid: sourceUuid }] : [];
  });
}

type Target = { type: QuestionTargetType; uuid: string; status?: string };
type Idea = { uuid: string; projectUuid: string; status: string; elaborationStatus: string | null };

export async function unresolvedHumanMentions(
  companyUuid: string,
  mentions: Mention[],
  targets: ReadonlyMap<string, Target>,
  ideaByUuid: ReadonlyMap<string, Idea>,
): Promise<Mention[]> {
  const visible = mentions.filter((m) => targets.has(approvalTargetKey(m)));
  const ideaUuids = new Set(visible.filter((m) => m.targetType === "idea").map((m) => m.targetUuid));
  const ideas = [...ideaUuids].flatMap((uuid) => {
    const idea = ideaByUuid.get(uuid);
    return idea && idea.status !== "closed" ? [idea] : [];
  });
  const contexts = ideas.length ? await loadIdeaTaskContexts(prisma, companyUuid, ideas) : new Map();
  const unfinished = visible.filter((m) => {
    const target = targets.get(approvalTargetKey(m))!;
    return !isFinishedGateTarget(target.type, target.status, ideaByUuid.get(target.uuid), contexts.get(target.uuid));
  });
  if (!unfinished.length) return [];

  const since = unfinished[0].createdAt;
  const reactions = new Map<string, number>();
  const keyFor = (type: string, uuid: string, user: string) => `${type}:${uuid}:${user}`;
  function remember(type: string, uuid: string, user: string, at: Date) {
    const key = keyFor(type, uuid, user);
    reactions.set(key, Math.max(reactions.get(key) ?? -Infinity, +at));
  }

  const byType = new Map<string, Set<string>>();
  for (const mention of unfinished) {
    const uuids = byType.get(mention.targetType) ?? new Set<string>();
    uuids.add(mention.targetUuid);
    byType.set(mention.targetType, uuids);
  }
  const onMentionedItems = [...byType].map(([targetType, uuids]) => ({ targetType, targetUuid: { in: [...uuids] } }));
  const mentionedUsers = [...new Set(unfinished.map((m) => m.mentionedUuid))];
  const [comments, activities, externalActor] = await Promise.all([
    prisma.comment.findMany({
      where: {
        companyUuid, OR: onMentionedItems, authorType: "user", authorUuid: { in: mentionedUsers },
        createdAt: { gt: since },
      },
      select: { targetType: true, targetUuid: true, authorUuid: true, createdAt: true },
    }),
    prisma.activity.findMany({
      where: {
        companyUuid, OR: onMentionedItems, actorType: "user", actorUuid: { in: mentionedUsers },
        action: { in: REACTION_ACTIONS }, createdAt: { gt: since },
      },
      select: { targetType: true, targetUuid: true, actorUuid: true, action: true, createdAt: true },
    }),
    prisma.agent.findFirst({ where: { companyUuid, builtInKind: EXTERNAL_ACTOR_KIND }, select: { uuid: true } }),
  ]);
  for (const c of comments) remember(c.targetType, c.targetUuid, c.authorUuid, c.createdAt);
  for (const a of activities) {
    if (a.action !== "status_changed" || a.targetType === "task") remember(a.targetType, a.targetUuid, a.actorUuid, a.createdAt);
  }

  if (externalActor) {
    const deliveries = await prisma.comment.findMany({
      where: {
        companyUuid, OR: onMentionedItems, authorType: "agent", authorUuid: externalActor.uuid,
      },
      select: { uuid: true, targetType: true, targetUuid: true },
    });
    if (deliveries.length) {
      const deliveryByUuid = new Map(deliveries.map((c) => [c.uuid, c]));
      // Inbound events are provider-global; only match company-scoped delivery UUIDs.
      const events = await prisma.externalInboundEvent.findMany({
        where: { commentUuids: { hasSome: [...deliveryByUuid.keys()] }, originalAt: { gt: since } },
        select: { provider: true, message: true, originalAt: true, commentUuids: true },
      });
      if (events.length) {
        const identities = await prisma.externalUserIdentity.findMany({
          where: {
            companyUuid, userUuid: { in: mentionedUsers },
            provider: { in: [...new Set(events.map((e) => e.provider))] },
          },
          select: { provider: true, externalUser: true, userUuid: true },
        });
        const identityByProvider = new Map(identities.map((i) => [JSON.stringify([i.provider, i.externalUser]), i.userUuid]));
        for (const event of events) {
          const sender = (event.message as { user?: unknown } | null)?.user;
          if (typeof sender !== "string") continue;
          const user = identityByProvider.get(JSON.stringify([event.provider, sender]));
          if (!user) continue;
          for (const uuid of event.commentUuids) {
            const delivery = deliveryByUuid.get(uuid);
            if (delivery) remember(delivery.targetType, delivery.targetUuid, user, event.originalAt);
          }
        }
      }
    }
  }

  const firstOpen = new Map<string, Mention>();
  for (const mention of unfinished) {
    const key = keyFor(mention.targetType, mention.targetUuid, mention.mentionedUuid);
    if (!firstOpen.has(key) && (reactions.get(key) ?? -Infinity) <= +mention.createdAt) firstOpen.set(key, mention);
  }
  return [...firstOpen.values()];
}
