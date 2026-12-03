"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useRelativeTime } from "@/components/agent-presence/hooks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DashboardAgent, DashboardSession } from "@/services/agent-dashboard.service";
import { useAgentDashboard } from "./use-agent-dashboard";

const BUSY_WINDOWS = ["24h", "7d"] as const;
type SortColumn = "name" | "status" | "heartbeat" | (typeof BUSY_WINDOWS)[number];
type Sort = { column: SortColumn; direction: "ascending" | "descending" };

function compareHeartbeat(a: DashboardAgent, b: DashboardAgent) {
  return (a.lastHeartbeatAt ?? "").localeCompare(b.lastHeartbeatAt ?? "");
}

function compareAgents(a: DashboardAgent, b: DashboardAgent, sort: Sort, locale: string) {
  const byName = () => a.name.localeCompare(b.name, locale);
  const direction = sort.direction === "ascending" ? 1 : -1;

  switch (sort.column) {
    case "name":
      return direction * byName();
    case "status":
      return direction * (Number(a.online) - Number(b.online)) || compareHeartbeat(b, a) || byName();
    case "heartbeat":
      if (!a.lastHeartbeatAt || !b.lastHeartbeatAt) {
        return Number(Boolean(b.lastHeartbeatAt)) - Number(Boolean(a.lastHeartbeatAt)) || byName();
      }
      return direction * compareHeartbeat(a, b) || byName();
    default:
      return direction * (a.busyPct[sort.column] - b.busyPct[sort.column]) || byName();
  }
}

function SessionList({ sessions }: { sessions: DashboardSession[] }) {
  const t = useTranslations("agentsDashboard");

  if (!sessions.length) return <span className="text-muted-foreground">{t("noSessions")}</span>;

  return (
    <ul className="space-y-2 whitespace-normal">
      {sessions.map((session, index) => (
        <li key={session.sessionUuid} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">{t("session", { number: index + 1 })}</span>
            {session.stale && <Badge variant="warning">{t("stale")}</Badge>}
          </div>
          {session.checkins.length === 0 ? (
            <p className="text-muted-foreground">{t("noCheckins")}</p>
          ) : (
            <ul className="space-y-1">
              {session.checkins.map((checkin) => {
                const project = `/projects/${checkin.projectUuid}`;
                const ideaProject = checkin.ideaProjectUuid ?? checkin.projectUuid;
                const linkClassName = "break-words text-primary underline-offset-4 hover:underline";
                return (
                  <li key={checkin.taskUuid} className="flex flex-col items-start">
                    {checkin.taskTitle === null ? (
                      <span className="text-muted-foreground">{t("privateTask")}</span>
                    ) : (
                      <Link className={linkClassName} href={`${project}/tasks/${checkin.taskUuid}`}>
                        {checkin.taskTitle}
                      </Link>
                    )}
                    {checkin.ideaUuid && checkin.ideaTitle !== null && (
                      <Link className={linkClassName} href={`/projects/${ideaProject}/dashboard?panel=${checkin.ideaUuid}`}>
                        {checkin.ideaTitle}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

export function AgentsDashboard({
  canViewAgents,
  checkingAccess = false,
  refreshSession,
}: {
  canViewAgents: boolean;
  checkingAccess?: boolean;
  refreshSession?: () => Promise<boolean>;
}) {
  const t = useTranslations("agentsDashboard");
  const common = useTranslations("common");
  const locale = useLocale();
  const format = useFormatter();
  const relativeTime = useRelativeTime();
  const { dashboard, status } = useAgentDashboard(canViewAgents, refreshSession);
  const [sort, setSort] = useState<Sort>({ column: "status", direction: "descending" });
  const forbidden = !checkingAccess && (!canViewAgents || status === "forbidden");
  const generatedAt = dashboard && !forbidden ? new Date(dashboard.generatedAt) : null;
  const agents = [...(dashboard?.agents ?? [])].sort((a, b) => compareAgents(a, b, sort, locale));

  function sortHeader(column: SortColumn, label: string) {
    const active = sort.column === column;
    const Icon = !active ? ArrowUpDown : sort.direction === "ascending" ? ArrowUp : ArrowDown;
    return (
      <TableHead key={column} scope="col" aria-sort={active ? sort.direction : undefined}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 px-2"
          title={column === "heartbeat" ? t("heartbeatHint") : undefined}
          onClick={() => setSort((current) => ({
            column,
            direction: current.column === column
              ? current.direction === "ascending" ? "descending" : "ascending"
              : column === "name" ? "ascending" : "descending",
          }))}
        >
          {label}
          <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
        </Button>
      </TableHead>
    );
  }

  return (
    <section className="min-w-0 space-y-4 p-4 md:p-6" aria-labelledby="agents-heading">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 id="agents-heading" className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        {generatedAt && (
          <time dateTime={generatedAt.toISOString()} className="text-sm text-muted-foreground">
            {t("lastRefreshed", { time: format.dateTime(generatedAt, { dateStyle: "medium", timeStyle: "medium" }) })}
          </time>
        )}
      </header>

      {forbidden ? (
        <p role="alert" className="rounded-md border p-4 text-sm">{t("forbidden")}</p>
      ) : (
        <>
          {status === "loading" && <p role="status" className="text-sm text-muted-foreground">{t("loading")}</p>}
          {status === "error" && <p role="alert" className="rounded-md border p-4 text-sm">{t("error")}</p>}
          {status === "ready" && !agents.length && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
          {generatedAt && agents.length > 0 && (
            <div className="overflow-hidden rounded-md border">
              <Table aria-labelledby="agents-heading">
                <TableHeader>
                  <TableRow>
                    {sortHeader("name", t("name"))}
                    <TableHead scope="col">{t("owner")}</TableHead>
                    {sortHeader("status", t("status"))}
                    <TableHead scope="col">{t("activeSessions")}</TableHead>
                    <TableHead scope="col" className="min-w-44">{t("checkins")}</TableHead>
                    {sortHeader("heartbeat", t("heartbeat"))}
                    {BUSY_WINDOWS.map((window) => sortHeader(window, t(window === "24h" ? "busy24h" : "busy7d")))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {agents.map((agent) => (
                    <TableRow key={agent.uuid} className="[&>td]:align-top">
                      <TableCell className="font-medium">{agent.name}</TableCell>
                      <TableCell>{agent.owner?.name ?? common("unknown")}</TableCell>
                      <TableCell><Badge variant={agent.online ? "success" : "secondary"}>{t(agent.online ? "online" : "offline")}</Badge></TableCell>
                      <TableCell className="tabular-nums">{agent.activeSessions.length}</TableCell>
                      <TableCell className="max-w-80"><SessionList sessions={agent.activeSessions} /></TableCell>
                      <TableCell>
                        {agent.lastHeartbeatAt ? (
                          <time dateTime={agent.lastHeartbeatAt}>
                            {relativeTime(agent.lastHeartbeatAt, generatedAt.getTime())}
                          </time>
                        ) : common("unknown")}
                      </TableCell>
                      {BUSY_WINDOWS.map((window) => (
                        <TableCell key={window} className="tabular-nums">
                          <div>{format.number(agent.busyPct[window], { style: "unit", unit: "percent" })}</div>
                          {!agent.historyComplete[window] && <div className="text-xs text-muted-foreground">{t("partialHistory")}</div>}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
