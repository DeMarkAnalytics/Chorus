"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CREDENTIAL_KINDS, PLAN_LIMIT_WINDOWS, type CredentialKind } from "@/lib/plan-limit-constants";
import { formatCompactTokens, headlineTokenTotal } from "@/lib/token-usage-format";
import { cn } from "@/lib/utils";
import type { DashboardAgent } from "@/services/agent-dashboard.service";
import type { AgentTokens, TokenCoverage, TokenTotals } from "@/services/agent-token-usage.service";
import type { PlanLimitAccount, PlanLimitEntry } from "@/services/plan-limit.service";

const TOKEN_WINDOWS = ["h24", "d7"] as const;
type TokenWindow = (typeof TOKEN_WINDOWS)[number];
// Sources the dashboard can never count (PRD FR-2 / out of scope).
const ALWAYS_UNCOUNTED = ["unreportedSessions", "handStartedCodex"] as const;
type UncountedSource = (typeof ALWAYS_UNCOUNTED)[number] | "handStartedClaude";

type LimitValue = Pick<PlanLimitEntry, "usedPercent" | "resetsAt" | "status" | "observedAt" | "stale">;

const headline = (t: TokenTotals) => formatCompactTokens(headlineTokenTotal(t.in, t.out));
/** No usage reported in 7 days: unknown, not zero (an old CLI, or a backend that never reports). */
export const hasTokenData = (tokens: AgentTokens | undefined): tokens is AgentTokens => Boolean(tokens?.coverage.length);

function NotAvailable({ hint }: { hint?: string }) {
  const t = useTranslations("agentsDashboard");
  return <span className="text-muted-foreground" title={hint}>{t("notAvailable")}</span>;
}

/** An estimate that cannot be given. */
function NoEstimate({ hint }: { hint: string }) {
  return <span className="text-muted-foreground" title={hint}>—</span>;
}

function useUsd() {
  const format = useFormatter();
  return (n: number) => format.number(n, { style: "currency", currency: "USD", maximumFractionDigits: n < 1 ? 4 : 2 });
}

export function TokenSpend({ tokens, window }: { tokens: AgentTokens | undefined; window: TokenWindow }) {
  const t = useTranslations("agentsDashboard");
  if (!hasTokenData(tokens)) return <NotAvailable hint={t("noTokenData")} />;
  const w = tokens[window];
  const n = formatCompactTokens;
  return (
    <div className="tabular-nums" title={t("tokenDetail", { in: n(w.in), out: n(w.out), cacheRead: n(w.cacheRead), cacheWrite: n(w.cacheWrite) })}>
      <div>{headline(w)}</div>
      <div className="text-xs text-muted-foreground">{t("tokenCache", { cacheRead: n(w.cacheRead), cacheWrite: n(w.cacheWrite) })}</div>
    </div>
  );
}

/** Priced models' sum for a window whose total is null because one model is unpriced. */
function pricedPart(tokens: AgentTokens, window: TokenWindow): number | null {
  const priced = tokens.byModel.map((m) => m[window].estUsd);
  const known = priced.filter((v): v is number => v !== null);
  return known.length > 0 && known.length < priced.length ? known.reduce((a, b) => a + b, 0) : null;
}

export function EstCost({ tokens, window }: { tokens: AgentTokens | undefined; window: TokenWindow }) {
  const t = useTranslations("agentsDashboard");
  const usd = useUsd();
  if (!hasTokenData(tokens)) return <NoEstimate hint={t("noTokenData")} />;
  const est = tokens[window].estUsd;
  if (est !== null) return <span className="tabular-nums">{usd(est)}</span>;
  const partial = pricedPart(tokens, window);
  return (
    <div className="tabular-nums">
      <NoEstimate hint={t("estUnpricedHint")} />
      {partial !== null && <div className="text-xs text-muted-foreground">{t("estPricedPart", { amount: usd(partial) })}</div>}
    </div>
  );
}

export function ModelBreakdown({ tokens }: { tokens: AgentTokens }) {
  const t = useTranslations("agentsDashboard");
  const usd = useUsd();
  return (
    <Table className="text-xs">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t("model")}</TableHead>
          <TableHead scope="col">{t("tokens24h")}</TableHead>
          <TableHead scope="col">{t("tokens7d")}</TableHead>
          <TableHead scope="col">{t("estCost7d")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tokens.byModel.map((m) => (
          <TableRow key={m.model ?? ""}>
            <TableCell>{m.model ?? <span className="text-muted-foreground">{t("unknownModel")}</span>}</TableCell>
            <TableCell className="tabular-nums">{headline(m.h24)}</TableCell>
            <TableCell className="tabular-nums">{headline(m.d7)}</TableCell>
            <TableCell className="tabular-nums">
              {m.d7.estUsd === null ? <NoEstimate hint={t("estUnpricedHint")} /> : usd(m.d7.estUsd)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function barColor(percent: number, status: string | null): string {
  if (status === "rejected" || percent >= 90) return "[--progress-indicator:var(--color-destructive)]";
  if (percent >= 75) return "[--progress-indicator:#D4A017] dark:[--progress-indicator:#E0B84A]";
  return "";
}

export function LimitBar({ label, value, now }: { label: string; value: LimitValue | undefined; now: Date }) {
  const t = useTranslations("agentsDashboard");
  const format = useFormatter();
  const percent = value?.usedPercent ?? null;
  const asOf = value?.observedAt
    ? t("asOf", { time: format.dateTime(new Date(value.observedAt), { dateStyle: "medium", timeStyle: "short" }) })
    : t("noLimitData");
  return (
    <div className="min-w-0 space-y-0.5" title={asOf} data-testid="limit-bar">
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="flex items-center gap-1 tabular-nums">
          {value?.stale && <Badge variant="warning" className="px-1 py-0 text-[10px]">{t("staleValue")}</Badge>}
          {percent === null ? <NotAvailable /> : format.number(percent / 100, { style: "percent", maximumFractionDigits: 0 })}
        </span>
      </div>
      {percent !== null && (
        <Progress
          value={percent}
          aria-label={label}
          className={cn(barColor(percent, value?.status ?? null), value?.stale && "opacity-50")}
        />
      )}
      {percent !== null && value?.resetsAt && (
        <div className="text-[11px] text-muted-foreground">
          {new Date(value.resetsAt) <= now
            ? t("resetSinceReading")
            : t("resets", { time: format.relativeTime(new Date(value.resetsAt), now) })}
        </div>
      )}
    </div>
  );
}

function windowLabel(t: ReturnType<typeof useTranslations<"agentsDashboard">>, window: string) {
  return window === "five_hour" ? t("window5h") : t("windowWeekly");
}

const isCredentialKind = (kind: string): kind is CredentialKind => (CREDENTIAL_KINDS as readonly string[]).includes(kind);

function kindLabel(t: ReturnType<typeof useTranslations<"agentsDashboard">>, kind: string) {
  return isCredentialKind(kind) ? t(`credential.${kind}`) : kind;
}

export function PlanLimits({ planLimits, now }: { planLimits: PlanLimitEntry[] | undefined; now: Date }) {
  const t = useTranslations("agentsDashboard");
  if (!planLimits?.length) return <NotAvailable hint={t("noLimitData")} />;
  const byKey = new Map<string, PlanLimitEntry[]>();
  for (const entry of planLimits) {
    const list = byKey.get(entry.credentialKey);
    if (list) list.push(entry);
    else byKey.set(entry.credentialKey, [entry]);
  }
  return (
    <ul className="space-y-2">
      {[...byKey].map(([key, entries]) => (
        <li key={key} className="space-y-1">
          <div className="text-xs font-medium" title={key}>{kindLabel(t, entries[0].credentialKind)}</div>
          <div className="grid grid-cols-2 gap-2">
            {PLAN_LIMIT_WINDOWS.map((window) => (
              <LimitBar key={window} label={windowLabel(t, window)} value={entries.find((e) => e.window === window)} now={now} />
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

function UsageRow({ agent, now }: { agent: DashboardAgent; now: Date }) {
  const t = useTranslations("agentsDashboard");
  const [open, setOpen] = useState(false);
  const canExpand = hasTokenData(agent.tokens) && agent.tokens.byModel.length > 0;
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <>
      <TableRow className="[&>td]:align-top [&>td]:whitespace-normal">
        <TableCell className="font-medium">
          <div className="flex items-start gap-1">
            {canExpand ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-2 h-6 px-1"
                aria-expanded={open}
                aria-label={t(open ? "hideModels" : "showModels", { name: agent.name })}
                onClick={() => setOpen((v) => !v)}
              >
                <Icon aria-hidden="true" className="size-4" />
              </Button>
            ) : <span className="w-5 shrink-0" />}
            <span className="min-w-0 [overflow-wrap:anywhere]">{agent.name}</span>
          </div>
        </TableCell>
        {TOKEN_WINDOWS.map((window) => (
          <TableCell key={window}><TokenSpend tokens={agent.tokens} window={window} /></TableCell>
        ))}
        {TOKEN_WINDOWS.map((window) => (
          <TableCell key={`est-${window}`}><EstCost tokens={agent.tokens} window={window} /></TableCell>
        ))}
        <TableCell><PlanLimits planLimits={agent.planLimits} now={now} /></TableCell>
      </TableRow>
      {open && canExpand && (
        <TableRow data-testid="model-breakdown">
          <TableCell colSpan={6} className="bg-muted/40 whitespace-normal">
            <ModelBreakdown tokens={agent.tokens} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

/** Uncounted sources for the coverage note, derived from each agent's coverage field. */
export function uncountedSources(agents: DashboardAgent[]): UncountedSource[] {
  const counted = new Set<TokenCoverage>(agents.flatMap((a) => a.tokens?.coverage ?? []));
  return [...ALWAYS_UNCOUNTED, ...(counted.has("cli_session") ? [] : ["handStartedClaude" as const])];
}

export function UsageTable({ agents, now }: { agents: DashboardAgent[]; now: Date }) {
  const t = useTranslations("agentsDashboard");
  const missing = uncountedSources(agents);
  return (
    <section className="space-y-2" aria-labelledby="agents-usage-heading">
      <h2 id="agents-usage-heading" className="text-lg font-semibold">{t("usageTitle")}</h2>
      <div className="overflow-x-auto rounded-md border">
        <Table aria-labelledby="agents-usage-heading" className="table-fixed min-w-[768px]">
          <TableHeader>
            <TableRow className="[&>th]:whitespace-normal">
              <TableHead scope="col" className="w-[15%]">{t("name")}</TableHead>
              <TableHead scope="col" className="w-[11%]">{t("tokens24h")}</TableHead>
              <TableHead scope="col" className="w-[11%]">{t("tokens7d")}</TableHead>
              <TableHead scope="col" className="w-[11%]" title={t("estHint")}>{t("estCost24h")}</TableHead>
              <TableHead scope="col" className="w-[11%]" title={t("estHint")}>{t("estCost7d")}</TableHead>
              <TableHead scope="col" className="w-[41%]">{t("planLimits")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {agents.map((agent) => <UsageRow key={agent.uuid} agent={agent} now={now} />)}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="coverage-note">
        {t("coverageNote", { sources: missing.map((s) => t(`uncounted.${s}`)).join(t("listSeparator")) })}
      </p>
    </section>
  );
}

export function AccountsSection({ accounts, now }: { accounts: PlanLimitAccount[]; now: Date }) {
  const t = useTranslations("agentsDashboard");
  return (
    <section className="space-y-2" aria-labelledby="agents-accounts-heading">
      <h2 id="agents-accounts-heading" className="text-lg font-semibold">{t("accountsTitle")}</h2>
      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noAccounts")}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table aria-labelledby="agents-accounts-heading" className="table-fixed min-w-[640px]">
            <TableHeader>
              <TableRow className="[&>th]:whitespace-normal">
                <TableHead scope="col" className="w-[25%]">{t("account")}</TableHead>
                <TableHead scope="col" className="w-[25%]">{t("accountAgents")}</TableHead>
                {PLAN_LIMIT_WINDOWS.map((window) => (
                  <TableHead key={window} scope="col" className="w-[25%]">{windowLabel(t, window)}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((account) => (
                <TableRow key={`${account.account}|${account.agents.map((a) => a.uuid).join(",")}`} className="[&>td]:align-top [&>td]:whitespace-normal">
                  <TableCell className="font-medium">
                    <div className="[overflow-wrap:anywhere]">{account.account}</div>
                    {account.aliased && (
                      <div className="text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">{account.credentialKeys.join(t("listSeparator"))}</div>
                    )}
                  </TableCell>
                  <TableCell className="[overflow-wrap:anywhere]">{account.agents.map((a) => a.name).join(t("listSeparator"))}</TableCell>
                  {PLAN_LIMIT_WINDOWS.map((window) => (
                    <TableCell key={window}>
                      <LimitBar label={windowLabel(t, window)} value={account.windows.find((w) => w.window === window)} now={now} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
