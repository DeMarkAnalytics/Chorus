// src/app/(dashboard)/projects/[uuid]/activity/page.tsx
// Server Component - UUID obtained from URL

import { getTranslations } from "next-intl/server";
import { Card } from "@/components/ui/card";
import { Monitor, Settings } from "lucide-react";
import { UserIdentityAvatar as UserAvatar } from "@/components/user-identity-avatar";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { listActivities } from "@/services/activity.service";
import { requireProjectPageAccess } from "../access-guard";
import { prisma } from "@/lib/prisma";
import { batchResolveActorIdentities } from "@/lib/uuid-resolver";
import { BLOCKED_TEXT } from "@/lib/task-block";
import { AnimatedEmptyState } from "@/components/animated-empty-state";

interface ActivityWithActor {
  uuid: string;
  targetType: string;
  targetUuid: string;
  action: string;
  value: unknown;
  createdAt: Date;
  actorName: string;
  actorType: string;
  actorUuid: string | null;
  avatarSeed?: string | null;
  isAgent: boolean;
}

const actionConfig: Record<string, { i18nKey: string; color: string }> = {
  created: { i18nKey: "activity.actionCreated", color: "text-[#5A9E6F] dark:text-[#6FD19A]" },
  updated: { i18nKey: "activity.actionUpdated", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  approved: { i18nKey: "activity.actionApproved", color: "text-[#5A9E6F] dark:text-[#6FD19A]" },
  rejected: { i18nKey: "activity.actionRejected", color: "text-[#D32F2F] dark:text-[#F08078]" },
  claimed: { i18nKey: "activity.actionClaimed", color: "text-[#7B1FA2] dark:text-[#C98FE0]" },
  at_job_ran: { i18nKey: "activity.actionAtJobRan", color: "text-green-700 dark:text-green-400" },
  at_job_missed: { i18nKey: "activity.actionAtJobMissed", color: "text-amber-700 dark:text-amber-400" },
  approval_requested: { i18nKey: "activity.actionApprovalRequested", color: "text-amber-700 dark:text-amber-400" },
  approval_answered: { i18nKey: "activity.actionApprovalAnswered", color: "text-green-700 dark:text-green-400" },
  approval_withdrawn: { i18nKey: "activity.actionApprovalWithdrawn", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  blocked: { i18nKey: "activity.actionBlocked", color: BLOCKED_TEXT },
  block_changed: { i18nKey: "activity.actionBlockChanged", color: BLOCKED_TEXT },
  unblocked: { i18nKey: "activity.actionUnblocked", color: "text-green-700 dark:text-green-400" },
  completed: { i18nKey: "activity.actionCompleted", color: "text-[#00796B] dark:text-[#4FD1C0]" },
  // "No design needed" on a proposal, and its Undo.
  design_waived: { i18nKey: "activity.actionDesignWaived", color: "text-amber-700 dark:text-amber-400" },
  design_snapshot_failed: { i18nKey: "activity.actionDesignSnapshotFailed", color: "text-[#D32F2F] dark:text-[#F08078]" },
  design_waiver_removed: { i18nKey: "activity.actionDesignWaiverRemoved", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  branch_recorded: { i18nKey: "activity.actionBranchRecorded", color: "text-green-700 dark:text-green-400" },
  branch_record_changed: { i18nKey: "activity.actionBranchRecordChanged", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  branch_record_removed: { i18nKey: "activity.actionBranchRecordRemoved", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  repository_removed: { i18nKey: "activity.actionRepositoryRemoved", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  pull_request_merged: { i18nKey: "activity.actionPullRequestMerged", color: "text-green-700 dark:text-green-400" },
  pull_request_closed: { i18nKey: "activity.actionPullRequestClosed", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  task_set_allowed: { i18nKey: "activity.actionTaskSetAllowed", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
  task_set_changed: { i18nKey: "activity.actionTaskSetChanged", color: "text-[#1976D2] dark:text-[#5AA9F0]" },
};

const entityTypeConfig: Record<string, { i18nKey: string; color: string }> = {
  idea: { i18nKey: "activity.entityIdea", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
  proposal: { i18nKey: "activity.entityProposal", color: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]" },
  task: { i18nKey: "activity.entityTask", color: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]" },
  document: { i18nKey: "activity.entityDocument", color: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]" },
  project: { i18nKey: "activity.entityProject", color: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]" },
};

function formatRelativeOrNull(date: Date, t: Awaited<ReturnType<typeof getTranslations>>): string | null {
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return t("time.justNow");
  if (minutes < 60) return t("time.minutesAgo", { minutes });
  if (hours < 24) return t("time.hoursAgo", { hours });
  if (days < 7) return t("time.daysAgo", { days });
  return null;
}

// The line under the sentence: the reason of a design waiver or a block, the designs without a snapshot, or the title.
function activityDetail(activity: ActivityWithActor, t: Awaited<ReturnType<typeof getTranslations>>): string | null {
  if (!activity.value || typeof activity.value !== "object") return null;
  const value = activity.value as { title?: unknown; reason?: unknown; failures?: unknown; repo?: unknown; branch?: unknown; pullRequest?: unknown };
  if (activity.action === "design_waived" && typeof value.reason === "string" && value.reason) {
    return t("activity.designWaiverReason", { reason: value.reason });
  }
  if (activity.action === "design_snapshot_failed") {
    const failures: { title?: unknown }[] = Array.isArray(value.failures) ? value.failures : [];
    const designs = failures.map((failure) => failure?.title).filter((title) => typeof title === "string" && title).join(", ");
    return designs ? t("activity.designSnapshotFailures", { designs }) : null;
  }
  if ((activity.action === "blocked" || activity.action === "block_changed") && typeof value.reason === "string") {
    return t("activity.taskHandoffReason", { reason: value.reason });
  }
  if (activity.action === "unblocked") {
    return value.reason === "end_time" ? t("activity.taskUnblockedAtEndTime") : null;
  }
  // A recorded branch or pull request.
  if (typeof value.repo === "string") {
    return [value.repo, value.branch, typeof value.pullRequest === "number" && `#${value.pullRequest}`].filter(Boolean).join(" · ");
  }
  return "title" in value ? String(value.title) : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function groupByDate(activities: ActivityWithActor[], t: any): Record<string, ActivityWithActor[]> {
  const groups: Record<string, ActivityWithActor[]> = {};

  activities.forEach((activity) => {
    const date = new Date(activity.createdAt);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    let key: string;
    if (date.toDateString() === today.toDateString()) {
      key = t("time.today");
    } else if (date.toDateString() === yesterday.toDateString()) {
      key = t("time.yesterday");
    } else {
      key = date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    }

    if (!groups[key]) {
      groups[key] = [];
    }
    groups[key].push(activity);
  });

  return groups;
}

interface PageProps {
  params: Promise<{ uuid: string }>;
}

export default async function ActivityPage({ params }: PageProps) {
  const { uuid: projectUuid } = await params;
  const t = await getTranslations();

  // Access gate: unauthenticated → /login, no project access → 404
  const { auth } = await requireProjectPageAccess(projectUuid);

  // Get Activities
  const { activities: rawActivities } = await listActivities({
    companyUuid: auth.companyUuid,
    projectUuid,
    skip: 0,
    take: 100,
    viewer: auth,
  });

  // Get Actor information
  const userUuids = [...new Set(rawActivities.filter((activity) => activity.actorType === "user").map((activity) => activity.actorUuid))];
  const agentUuids = [...new Set(rawActivities.filter((activity) => activity.actorType === "agent").map((activity) => activity.actorUuid))];

  const [users, agents, adminIdentities] = await Promise.all([
    prisma.user.findMany({
      where: { uuid: { in: userUuids }, companyUuid: auth.companyUuid },
      select: { uuid: true, name: true, avatarSeed: true },
    }),
    prisma.agent.findMany({
      where: { uuid: { in: agentUuids }, companyUuid: auth.companyUuid },
      select: { uuid: true, name: true },
    }),
    batchResolveActorIdentities(auth.companyUuid, rawActivities
      .filter((activity) => activity.actorType === "super_admin")
      .map((activity) => ({ type: activity.actorType, uuid: activity.actorUuid }))),
  ]);

  const userMap = new Map(users.map((u) => [u.uuid, { uuid: u.uuid, name: u.name || t("common.unknown"), avatarSeed: u.avatarSeed, isAgent: false }]));
  const agentMap = new Map(agents.map((a) => [a.uuid, { uuid: a.uuid, name: a.name, avatarSeed: null, isAgent: true }]));
  const adminMap = new Map([...adminIdentities.values()].map((actor) => [actor.uuid, { ...actor, isAgent: false }]));

  // Format Activities
  const activities: ActivityWithActor[] = rawActivities.map((activity) => {
    const resolvedActor = activity.actorType === "user"
      ? userMap.get(activity.actorUuid)
      : activity.actorType === "agent"
        ? agentMap.get(activity.actorUuid)
        : activity.actorType === "super_admin"
          ? adminMap.get(activity.actorUuid)
          : undefined;
    const actor = resolvedActor ?? { uuid: null, name: t("common.system"), avatarSeed: null, isAgent: false };

    return {
      uuid: activity.uuid,
      actorType: activity.actorType,
      targetType: activity.targetType,
      targetUuid: activity.targetUuid,
      action: activity.action,
      value: activity.value,
      createdAt: activity.createdAt,
      actorName: actor.name,
      actorUuid: actor.uuid,
      avatarSeed: actor.avatarSeed,
      isAgent: actor.isAgent,
    };
  });

  const groupedActivities = groupByDate(activities, t);

  return (
    <div className="p-4 md:p-8">
      {/* Header */}
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-foreground">{t("activity.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("activity.subtitle")}</p>
      </div>

      {/* Activity Feed */}
      {activities.length === 0 ? (
        <AnimatedEmptyState>
          <Card className="flex flex-col items-center justify-center p-12 text-center border-border">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-secondary">
              <Monitor className="h-8 w-8 text-muted-foreground" />
            </div>
            <h3 className="mb-2 text-lg font-medium text-foreground">{t("activity.noActivity")}</h3>
            <p className="max-w-sm text-sm text-muted-foreground">{t("activity.noActivityDesc")}</p>
          </Card>
        </AnimatedEmptyState>
      ) : (
        <div className="space-y-8">
          {Object.entries(groupedActivities).map(([dateLabel, items]) => (
            <div key={dateLabel}>
              <h3 className="mb-4 text-sm font-medium text-muted-foreground">{dateLabel}</h3>
              <div className="space-y-3">
                {items.map((activity, index) => {
                  const actionConf = actionConfig[activity.action] || actionConfig.updated;
                  const entityConf = entityTypeConfig[activity.targetType] || entityTypeConfig.project;
                  const detail = activityDetail(activity, t);

                  return (
                    <Card key={activity.uuid} className="flex items-start gap-4 border-border p-4" style={{ animation: `fade-in-up 0.2s ease-out ${index * 0.04}s both` }}>
                      <div className={`mt-0.5 flex h-8 w-8 items-center justify-center rounded-full ${activity.isAgent ? "bg-[#E3F2FD] dark:bg-[#13253a]" : "bg-secondary"}`}>
                        {activity.isAgent ? (
                          <Monitor className="h-4 w-4 text-[#1976D2] dark:text-[#5AA9F0]" />
                        ) : activity.actorType === "user" && activity.actorUuid ? (
                          <UserAvatar userUuid={activity.actorUuid} name={activity.actorName} avatarSeed={activity.avatarSeed} size={32} decorative />
                        ) : (
                          <Settings className="h-4 w-4 text-muted-foreground" aria-hidden />
                        )}
                      </div>

                      {/* The Card is a column, so this block is only as wide as its text unless told otherwise.
                          Full width lets a long line under the sentence end with an ellipsis inside the card. */}
                      <div className="w-full flex-1 min-w-0">
                        <div className="flex items-center gap-2 text-sm">
                          <span className="font-medium text-foreground">{activity.actorName}</span>
                          <span className={actionConf.color}>{t(actionConf.i18nKey)}</span>
                          <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${entityConf.color}`}>
                            {t(entityConf.i18nKey)}
                          </span>
                        </div>
                        {detail !== null ? (
                          <p className="mt-1 text-sm text-muted-foreground truncate" title={detail}>
                            {detail}
                          </p>
                        ) : null}
                      </div>

                      <div className="text-xs text-muted-foreground whitespace-nowrap">
                        {formatRelativeOrNull(activity.createdAt, t) ?? <FormattedDateTime date={activity.createdAt} />}
                      </div>
                    </Card>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
