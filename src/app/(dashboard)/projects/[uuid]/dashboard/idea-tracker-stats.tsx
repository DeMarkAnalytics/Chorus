"use client";

// src/app/(dashboard)/projects/[uuid]/dashboard/idea-tracker-stats.tsx
// IdeaTracker Stats Tab — Stats Cards, Task Pipeline, Recent Activity

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { useRealtimeEntityTypeEvent } from "@/contexts/realtime-context";
import { activityAction, activityActorName, activityEntity } from "@/lib/activity-text";
import { formatRelativeTime } from "./utils";
import {
  Lightbulb,
  LayoutGrid,
  ClipboardList,
  FileText,
  Loader2,
} from "lucide-react";

interface ProjectStats {
  ideas: { total: number; open: number };
  tasks: { total: number; inProgress: number; todo: number; toVerify: number; done: number };
  proposals: { total: number; pending: number };
  documents: { total: number };
}

interface ActivityItem {
  uuid: string;
  targetType: string;
  action: string;
  actorName: string;
  actorType: string;
  createdAt: string;
}

interface StatsData {
  stats: ProjectStats;
  recentActivities: ActivityItem[];
}

// A part of the bar has the text color of its task status, which is readable on a card.
// Tailwind only finds whole class names, so none of them is put together from parts.
const pipelineColors = [
  { key: "todo", bg: "bg-status-open-text" },
  { key: "inProgress", bg: "bg-status-in-progress-text" },
  { key: "toVerify", bg: "bg-status-to-verify-text" },
  { key: "done", bg: "bg-status-done-text" },
] as const;

// The dot of an entry says what kind of item it is about.
const activityDotColors: Record<string, string> = {
  idea: "bg-kind-idea",
  task: "bg-kind-task",
  proposal: "bg-kind-proposal",
  document: "bg-kind-document",
};


interface IdeaTrackerStatsProps {
  projectUuid: string;
  initialData?: StatsData;
}

export function IdeaTrackerStats({ projectUuid, initialData }: IdeaTrackerStatsProps) {
  const tRoot = useTranslations();
  const t = useTranslations("ideaTracker");
  const [data, setData] = useState<StatsData | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);

  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectUuid}/stats`);
      if (!res.ok) return;
      const json = await res.json();
      if (json.success) {
        setData(json.data);
      }
    } finally {
      setLoading(false);
    }
  }, [projectUuid]);

  // Only fetch on mount if no initial data was provided
  useEffect(() => {
    if (!initialData) fetchStats();
  }, [fetchStats, initialData]);

  // Live refresh when ideas/tasks/proposals/documents change
  useRealtimeEntityTypeEvent(["idea", "task", "proposal", "document"], fetchStats);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!data) {
    return null;
  }

  const { stats, recentActivities } = data;

  const statCards = [
    {
      label: t("stats.totalIdeas"),
      value: stats.ideas.total,
      badge: stats.ideas.open > 0 ? t("stats.openCount", { count: stats.ideas.open }) : null,
      badgeStyle: "bg-primary/[0.13] text-primary",
      // Idea browsing lives in this Dashboard (the /ideas page was removed).
      href: `/projects/${projectUuid}/dashboard`,
      icon: <Lightbulb className="h-5 w-5 text-kind-idea" />,
    },
    {
      label: t("stats.totalTasks"),
      value: stats.tasks.total,
      badge: stats.tasks.inProgress > 0 ? t("stats.activeCount", { count: stats.tasks.inProgress }) : null,
      badgeStyle: "bg-success-surface text-success-text",
      href: `/projects/${projectUuid}/tasks`,
      icon: <LayoutGrid className="h-5 w-5 text-kind-task" />,
    },
    {
      label: t("stats.totalProposals"),
      value: stats.proposals.total,
      badge: stats.proposals.pending > 0 ? t("stats.pendingCount", { count: stats.proposals.pending }) : null,
      badgeStyle: "bg-primary/[0.13] text-primary",
      href: `/projects/${projectUuid}/proposals`,
      icon: <ClipboardList className="h-5 w-5 text-kind-proposal" />,
    },
    {
      label: t("stats.totalDocuments"),
      value: stats.documents.total,
      badge: null,
      badgeStyle: "",
      href: `/projects/${projectUuid}/documents`,
      icon: <FileText className="h-5 w-5 text-kind-document" />,
    },
  ];

  const pipelineCounts = [stats.tasks.todo, stats.tasks.inProgress, stats.tasks.toVerify, stats.tasks.done];
  const pipelineTotal = stats.tasks.total;

  const pipelineLegend = [
    { key: "todo", label: t("stats.todoCount", { count: stats.tasks.todo }) },
    { key: "inProgress", label: t("stats.inProgressCount", { count: stats.tasks.inProgress }) },
    { key: "toVerify", label: t("stats.toVerifyCount", { count: stats.tasks.toVerify }) },
    { key: "done", label: t("stats.doneCount", { count: stats.tasks.done }) },
  ];

  return (
    <div className="flex flex-col gap-6">
      {/* Stats Cards Row */}
      <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        {statCards.map((stat) => (
          <Link key={stat.label} href={stat.href}>
            <Card className="cursor-pointer rounded-2xl border-0 bg-card p-3 shadow-none transition-all hover:shadow-md md:p-5">
              <div className="mb-2 flex items-center justify-between md:mb-3.5">
                {/* The icon has the color of its kind, on a quiet tile. */}
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-secondary md:h-10 md:w-10 md:rounded-xl">
                  {stat.icon}
                </div>
                {stat.badge && (
                  <span className={`hidden rounded-lg px-2.5 py-1 text-[11px] font-medium sm:inline ${stat.badgeStyle}`}>
                    {stat.badge}
                  </span>
                )}
              </div>
              <div className="text-2xl font-semibold leading-none tracking-tight text-foreground md:text-[32px]">
                {stat.value}
              </div>
              <div className="mt-0.5 text-[12px] text-muted-foreground md:text-[13px]">{stat.label}</div>
            </Card>
          </Link>
        ))}
      </div>

      {/* Bottom Row: Task Pipeline + Recent Activity */}
      <div className="grid min-h-0 gap-5 lg:grid-cols-2">
        {/* Task Pipeline Card */}
        <Card className="flex flex-col rounded-2xl border-0 bg-card p-6 shadow-none">
          <div className="mb-5 flex items-center justify-between">
            <h2 className="text-[16px] font-semibold text-foreground">{t("stats.taskPipeline")}</h2>
            <span className="text-[12px] text-muted-foreground">{t("stats.totalCount", { count: pipelineTotal })}</span>
          </div>

          {pipelineTotal > 0 ? (
            <>
              {/* Progress Bar */}
              <div className="mb-5 flex h-3 w-full overflow-hidden rounded-md">
                {pipelineCounts.map((count, i) =>
                  count > 0 ? (
                    <div
                      key={pipelineColors[i].key}
                      data-testid={`pipeline-part-${pipelineColors[i].key}`}
                      className={`h-full ${pipelineColors[i].bg}`}
                      style={{ width: `${(count / pipelineTotal) * 100}%` }}
                    />
                  ) : null
                )}
              </div>

              {/* Legend */}
              <div className="flex flex-wrap gap-5">
                {pipelineLegend.map((item, i) => (
                  <div key={item.key} className="flex items-center gap-1.5">
                    <div className={`h-2.5 w-2.5 rounded-sm ${pipelineColors[i].bg}`} />
                    <span className="text-[12px] text-muted-foreground">{item.label}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center py-10 text-[13px] text-muted-foreground">
              {t("stats.noTasks")}
            </div>
          )}
        </Card>

        {/* Recent Activity Card */}
        <Card className="flex flex-col rounded-2xl border-0 bg-card p-6 shadow-none">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-[16px] font-semibold text-foreground">{t("stats.recentActivity")}</h2>
            <Link href={`/projects/${projectUuid}/activity`} className="text-[12px] font-medium text-primary hover:underline">
              {t("stats.viewAll")}
            </Link>
          </div>

          {recentActivities.length > 0 ? (
            <div className="flex flex-col">
              {recentActivities.map((activity, i) => {
                const dotColor = Object.hasOwn(activityDotColors, activity.targetType) ? activityDotColors[activity.targetType] : "bg-muted-foreground";
                return (
                  <div key={activity.uuid} className={`flex items-start gap-3 py-3 ${i < recentActivities.length - 1 ? "border-b border-secondary" : ""}`}>
                    <div className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dotColor}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] text-foreground">
                        {activityActorName(activity, tRoot)} {tRoot(activityAction(activity.action).i18nKey)} {tRoot(activityEntity(activity.targetType).i18nKey)}
                      </p>
                      <span className="text-[11px] text-muted-foreground">
                        {formatRelativeTime(activity.createdAt, tRoot)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center py-10 text-[13px] text-muted-foreground">
              {t("stats.noActivity")}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
