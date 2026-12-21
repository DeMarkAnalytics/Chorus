"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { DashboardAgent } from "@/services/agent-dashboard.service";
import type { readCapabilities } from "@/services/agent-capabilities.service";

export const capabilityTypes = ["skill", "workflow", "plugin", "mcp_server", "subagent", "hook", "setting", "tool"] as const;

export function CapabilityChips({ items }: { items: DashboardAgent["capabilities"] }) {
  const t = useTranslations("agentCapabilities");
  if (items === "unavailable" || !items?.length) return <p className="whitespace-normal text-xs text-muted-foreground">{t("title")} · {t(items === "unavailable" ? "unavailable" : items ? "empty" : "missing")}</p>;
  return (
    <div aria-label={t("title")} role="group" className="mt-1 flex flex-wrap gap-1">
      {capabilityTypes.map(type => {
        const count = items.filter(item => item.type === type).length;
        return count ? <Badge variant="secondary" key={type}>{t(type)} {count}</Badge> : null;
      })}
    </div>
  );
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof readCapabilities>>>;

export function CapabilityDetail({ snapshot }: { snapshot: Snapshot }) {
  const t = useTranslations("agentCapabilities");
  const format = useFormatter();
  const { items, reportedAt } = snapshot;
  return (
    <section className="space-y-3 rounded-xl border p-6 text-sm">
      <h2 className="text-base font-semibold">{t("title")}</h2>
      {reportedAt && <time className="text-muted-foreground" dateTime={reportedAt.toISOString()}>
        {t("asOf", { time: format.dateTime(reportedAt, { dateStyle: "medium", timeStyle: "long" }) })}
      </time>}
      {!items?.length && <p>{t(items ? "empty" : reportedAt ? "unavailable" : "missing")}</p>}
      {capabilityTypes.map(type => {
        const group = items?.filter(item => item.type === type);
        return group?.length ? (
          <div key={type}>
            <h3 className="font-medium">{t(type)}</h3>
            <ul className="break-all">
              {group.map(({ name, source }) => (
                <li key={JSON.stringify([name, source])}>{name} <span className="text-muted-foreground">{source}</span></li>
              ))}
            </ul>
          </div>
        ) : null;
      })}
    </section>
  );
}
