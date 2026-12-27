import { prisma } from "@/lib/prisma";
import { QUESTION_ANSWER_RECORDED, type QuestionTargetType } from "@/types/question-round";
import { approvalTargetKey } from "./approval-request-target";
import { EXTERNAL_ACTOR_KIND } from "./external-comms/provider";
import { isFinishedGateTarget } from "./human-gate-rules";
import { loadIdeaTaskContexts } from "./idea-task-context.service";

const REACTION_ACTIONS = [
  "elaboration_answered", "elaboration_verified", "questions_answered", "approval_answered",
  "approved", "rejected_to_draft", "status_changed", "execution_started", QUESTION_ANSWER_RECORDED,
];

const MICROS_PER_MILLISECOND = BigInt(1_000);

type Mention = {
  uuid: string;
  targetType: string;
  targetUuid: string;
  mentionedUuid: string;
  createdAt: Date;
  sourceDescriptionRevision: number | null;
  sourceVisibleMicros: bigint | null;
};

export async function loadHumanMentions(companyUuid: string, agentUuid: string): Promise<Mention[]> {
  const mentions = await prisma.mention.findMany({
    where: { companyUuid, actorType: "agent", actorUuid: agentUuid, mentionedType: "user" },
    select: {
      uuid: true, sourceType: true, sourceUuid: true, mentionedUuid: true, createdAt: true,
      sourceDescriptionRevision: true, sourceVisibleMicros: true,
    },
  });
  const commentUuids = mentions.filter((m) => m.sourceType === "comment").map((m) => m.sourceUuid);
  const comments = commentUuids.length ? await prisma.comment.findMany({
    where: { companyUuid, uuid: { in: [...new Set(commentUuids)] }, authorType: "agent", authorUuid: agentUuid },
    select: { uuid: true, targetType: true, targetUuid: true, createdAt: true },
  }) : [];
  const commentByUuid = new Map(comments.map((c) => [c.uuid, c]));
  return mentions.flatMap(({ sourceType, sourceUuid, ...mention }) => {
    if (sourceType === "comment") {
      const comment = commentByUuid.get(sourceUuid);
      // Delivery and replies can precede the background mention write.
      return comment
        ? [{ ...mention, targetType: comment.targetType, targetUuid: comment.targetUuid, createdAt: comment.createdAt }]
        : [];
    }
    return sourceType === "idea" || sourceType === "task"
      ? [{ ...mention, targetType: sourceType, targetUuid: sourceUuid }] : [];
  }).sort((a, b) => +a.createdAt - +b.createdAt || a.uuid.localeCompare(b.uuid));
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
  const unfinishedTargets = new Set<string>();
  for (const key of new Set(visible.map(approvalTargetKey))) {
    const target = targets.get(key)!;
    if (!isFinishedGateTarget(target.type, target.status, ideaByUuid.get(target.uuid), contexts.get(target.uuid))) {
      unfinishedTargets.add(key);
    }
  }
  const unfinished = visible.filter((m) => unfinishedTargets.has(approvalTargetKey(m)));
  if (!unfinished.length) return [];

  const since = unfinished[0].createdAt;
  const reactionTimes = new Map<string, number>();
  const visibleRevisions = new Map<string, number>();
  const externalTimes = new Map<string, bigint>();
  const keyFor = (type: string, uuid: string, user: string) => `${type}:${uuid}:${user}`;
  function remember(type: string, uuid: string, user: string, at: Date, revision?: number | null) {
    const key = keyFor(type, uuid, user);
    reactionTimes.set(key, Math.max(reactionTimes.get(key) ?? -Infinity, +at));
    if (revision != null) visibleRevisions.set(key, Math.max(visibleRevisions.get(key) ?? 0, revision));
  }

  const byType = new Map<string, Set<string>>();
  const earliestRevisions = new Map<string, { targetType: string; targetUuid: string; revision: number }>();
  for (const mention of unfinished) {
    const { targetType, targetUuid, sourceDescriptionRevision } = mention;
    const key = approvalTargetKey(mention);
    if (sourceDescriptionRevision != null &&
        sourceDescriptionRevision < (earliestRevisions.get(key)?.revision ?? Infinity)) {
      earliestRevisions.set(key, { targetType, targetUuid, revision: sourceDescriptionRevision });
    }
    const uuids = byType.get(mention.targetType) ?? new Set<string>();
    uuids.add(mention.targetUuid);
    byType.set(mention.targetType, uuids);
  }
  const onMentionedItems = [...byType].map(([targetType, uuids]) => ({ targetType, targetUuid: { in: [...uuids] } }));
  const mentionedUsers = [...new Set(unfinished.map((m) => m.mentionedUuid))];
  // A revision proves visibility even when timestamps tie or come from different app hosts.
  const recentOrVersioned = [
    { OR: onMentionedItems, createdAt: { gt: since } },
    ...Array.from(earliestRevisions.values(), ({ targetType, targetUuid, revision }) => ({
      targetType, targetUuid, visibleDescriptionRevision: { gte: revision },
    })),
  ];
  const [comments, activities, answers, externalActor] = await Promise.all([
    prisma.comment.findMany({
      where: {
        companyUuid, authorType: "user", authorUuid: { in: mentionedUsers }, OR: recentOrVersioned,
      },
      select: { targetType: true, targetUuid: true, authorUuid: true, createdAt: true, visibleDescriptionRevision: true },
    }),
    prisma.activity.findMany({
      where: {
        companyUuid, actorType: "user", actorUuid: { in: mentionedUsers },
        action: { in: REACTION_ACTIONS }, OR: recentOrVersioned,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        targetType: true, targetUuid: true, actorUuid: true, action: true, createdAt: true, value: true,
        visibleDescriptionRevision: true,
      },
    }),
    prisma.question.findMany({
      where: {
        round: { companyUuid, OR: onMentionedItems },
        answeredByType: "user", answeredByUuid: { in: mentionedUsers }, answeredAt: { gt: since },
      },
      select: {
        answeredByUuid: true, answeredAt: true, round: { select: { targetType: true, targetUuid: true } },
      },
    }),
    prisma.agent.findFirst({ where: { companyUuid, builtInKind: EXTERNAL_ACTOR_KIND }, select: { uuid: true } }),
  ]);
  for (const c of comments) remember(c.targetType, c.targetUuid, c.authorUuid, c.createdAt, c.visibleDescriptionRevision);
  for (const answer of answers) {
    if (answer.answeredByUuid && answer.answeredAt) {
      remember(answer.round.targetType, answer.round.targetUuid, answer.answeredByUuid, answer.answeredAt);
    }
  }
  const legacySendBacks = new Map<string, { status: string; at: Date }>();
  for (const a of activities) {
    const value = a.value as { from?: string; to?: string; status?: string; sentBackFromPending?: boolean; answerRecorded?: boolean } | null;
    if (value?.answerRecorded && (a.action === "questions_answered" || a.action === "elaboration_answered")) continue;
    const key = keyFor(a.targetType, a.targetUuid, a.actorUuid);
    if (a.action === "execution_started") {
      if (a.targetType !== "task") continue;
      legacySendBacks.delete(key);
      if (value?.from !== "to_verify") continue;
      if ((value.to === "in_progress" || value.to === "open") && value.sentBackFromPending === undefined) {
        legacySendBacks.set(key, { status: value.to, at: a.createdAt });
      }
      if (value.to !== "done" &&
          !(value.sentBackFromPending && (value.to === "in_progress" || value.to === "open"))) continue;
    }
    if (a.action === "status_changed") {
      // Older send-backs recorded the status action separately from the transition.
      const sentBack = legacySendBacks.get(key);
      legacySendBacks.delete(key);
      if (a.targetType === "task" && sentBack && value?.status === sentBack.status) {
        remember(a.targetType, a.targetUuid, a.actorUuid, sentBack.at);
      }
      continue;
    }
    remember(a.targetType, a.targetUuid, a.actorUuid, a.createdAt, a.visibleDescriptionRevision);
  }

  let firstExternalTime: Date | undefined;
  for (const mention of unfinished) {
    const time = mention.sourceDescriptionRevision == null ? mention.createdAt
      : mention.sourceVisibleMicros === null ? null : new Date(Number(mention.sourceVisibleMicros / MICROS_PER_MILLISECOND));
    if (time && (!firstExternalTime || time < firstExternalTime)) firstExternalTime = time;
  }
  if (externalActor && firstExternalTime) {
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
        where: { commentUuids: { hasSome: [...deliveryByUuid.keys()] }, originalAt: { gte: firstExternalTime } },
        select: { provider: true, message: true, originalAt: true, commentUuids: true },
      });
      if (events.length) {
        const liveUsers = await prisma.user.findMany({
          where: { companyUuid, uuid: { in: mentionedUsers }, status: "active", deletedAt: null },
          select: { uuid: true },
        });
        const identities = await prisma.externalUserIdentity.findMany({
          where: {
            companyUuid, userUuid: { in: liveUsers.map((u) => u.uuid) },
            provider: { in: [...new Set(events.map((e) => e.provider))] },
          },
          select: { provider: true, externalUser: true, userUuid: true },
        });
        const identityByProvider = new Map(identities.map((i) => [JSON.stringify([i.provider, i.externalUser]), i.userUuid]));
        for (const event of events) {
          const message = event.message as { user?: unknown; originalAtMicros?: unknown } | null;
          const sender = message?.user;
          if (typeof sender !== "string") continue;
          const user = identityByProvider.get(JSON.stringify([event.provider, sender]));
          if (!user) continue;
          const storedMillis = BigInt(+event.originalAt);
          const precision = message?.originalAtMicros;
          const exact = typeof precision === "string" && /^\d{1,19}$/.test(precision) ? BigInt(precision) : undefined;
          const micros = exact !== undefined && exact / MICROS_PER_MILLISECOND === storedMillis ? exact : storedMillis * MICROS_PER_MILLISECOND;
          for (const uuid of event.commentUuids) {
            const delivery = deliveryByUuid.get(uuid);
            if (delivery) {
              const key = keyFor(delivery.targetType, delivery.targetUuid, user);
              const latest = externalTimes.get(key);
              if (latest === undefined || micros > latest) externalTimes.set(key, micros);
            }
          }
        }
      }
    }
  }

  const firstTimed = new Map<string, Mention>();
  const firstVersioned = new Map<string, Mention>();
  for (const mention of unfinished) {
    const key = keyFor(mention.targetType, mention.targetUuid, mention.mentionedUuid);
    const localReaction = mention.sourceDescriptionRevision == null
      ? (reactionTimes.get(key) ?? -Infinity) > +mention.createdAt
      : (visibleRevisions.get(key) ?? -Infinity) >= mention.sourceDescriptionRevision;
    // A versioned mention can be cleared by a provider only with a send time after confirmed visibility.
    const sendMicros = externalTimes.get(key);
    const externalReaction = sendMicros !== undefined && (mention.sourceDescriptionRevision == null
      ? sendMicros / MICROS_PER_MILLISECOND > BigInt(+mention.createdAt)
      : mention.sourceVisibleMicros !== null && sendMicros > mention.sourceVisibleMicros);
    if (localReaction || externalReaction) continue;
    if (mention.sourceDescriptionRevision == null) {
      if (!firstTimed.has(key)) firstTimed.set(key, mention);
    } else if (mention.sourceDescriptionRevision < (firstVersioned.get(key)?.sourceDescriptionRevision ?? Infinity)) {
      firstVersioned.set(key, mention);
    }
  }
  // Revisions order edits to one description. Compare the earliest such edit
  // with legacy or comment mentions using the timestamps those mentions have.
  for (const [key, edit] of firstVersioned) {
    const timed = firstTimed.get(key);
    if (!timed || +edit.createdAt < +timed.createdAt ||
        (+edit.createdAt === +timed.createdAt && edit.uuid.localeCompare(timed.uuid) < 0)) firstTimed.set(key, edit);
  }
  return [...firstTimed.values()].sort((a, b) => +a.createdAt - +b.createdAt || a.uuid.localeCompare(b.uuid));
}
