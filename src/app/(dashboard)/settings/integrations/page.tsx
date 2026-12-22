"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { CircleCheck, Hash, Mail, MessagesSquare, ShieldAlert, type LucideIcon } from "lucide-react";
import { authFetch } from "@/lib/auth-client";
import { useWorkspaceUsersAccess } from "@/components/workspace-users-navigation";
import { ProviderConfigForm } from "@/components/integrations/provider-config-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ProviderConfigView } from "@/services/external-comms/config/service";

// Slack is the only provider with a config schema; the others are listed as not available.
const PROVIDERS: { id: string; icon: LucideIcon; configurable: boolean }[] = [
  { id: "slack", icon: Hash, configurable: true },
  { id: "teams", icon: MessagesSquare, configurable: false },
  { id: "email", icon: Mail, configurable: false },
];
const SELECTED = "slack";
const CONNECTION_REFRESH_MS = 10_000;

type Load = { state: "loading" | "failed" | "unavailable" | "denied" } | { state: "ready"; view: ProviderConfigView };

function ConnectionBadge({ view }: { view: ProviderConfigView }) {
  const t = useTranslations("integrations.connection");
  if (view.connection === "connected") {
    const secrets = view.fields.filter(field => field.type === "secret");
    const envTokens = secrets.length > 0 && secrets.every(field => field.source === "env");
    return (
      <Badge className="bg-green-50 text-[11px] text-green-700 dark:bg-[#14281A] dark:text-[#6FD19A]">
        <CircleCheck aria-hidden="true" />{t(envTokens ? "connectedEnv" : "connected")}
      </Badge>
    );
  }
  if (view.connection === "disabled") return <Badge variant="outline" className="bg-secondary text-[11px] text-muted-foreground">{t("disabled")}</Badge>;
  return <Badge className="bg-amber-50 text-[11px] text-amber-700 dark:bg-[#2E2310] dark:text-[#F2C26B]">{t("disconnected")}</Badge>;
}

function ProviderCard({ provider, view }: { provider: (typeof PROVIDERS)[number]; view: ProviderConfigView | null }) {
  const t = useTranslations("integrations");
  const Icon = provider.icon;
  return (
    <li>
      <Card className={cn("h-full gap-3.5 rounded-xl p-4 shadow-none", provider.id === SELECTED && "border-primary ring-1 ring-primary")}>
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><Icon className="size-[18px]" aria-hidden="true" /></span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{t(`${provider.id}.name`)}</p>
            <p className="text-xs text-muted-foreground">{provider.configurable ? t(`${provider.id}.description`) : t("noSchema")}</p>
          </div>
        </div>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
          {!provider.configurable ? (
            <><Badge variant="outline" className="bg-secondary text-[11px] text-muted-foreground">{t("notAvailable")}</Badge><span className="text-muted-foreground">{t("notInstalled")}</span></>
          ) : view && (
            <><ConnectionBadge view={view} /><a href="#integration-config" className="text-primary hover:underline">{t("configure")}</a></>
          )}
        </div>
      </Card>
    </li>
  );
}

export default function IntegrationsSettingsPage() {
  const t = useTranslations("integrations");
  const { access, retry } = useWorkspaceUsersAccess();
  const [load, setLoad] = useState<Load>({ state: "loading" });

  const fetchView = useCallback(async () => {
    setLoad({ state: "loading" });
    try {
      const response = await authFetch(`/api/external-comms/config/${SELECTED}`, { cache: "no-store" });
      // Access was already confirmed, so a 403 here means the integration belongs to no or another workspace.
      if (response.status === 403) { setLoad({ state: "unavailable" }); return; }
      if (response.status === 401) { setLoad({ state: "denied" }); return; }
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error();
      setLoad({ state: "ready", view: result.data });
    } catch {
      setLoad({ state: "failed" });
    }
  }, []);
  useEffect(() => { if (access === "allowed") void fetchView(); }, [access, fetchView]);

  // The provider connects after a save returns, so the badge follows the live state. Only `connection` is replaced: edits stay.
  const ready = load.state === "ready";
  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const result = await (await authFetch(`/api/external-comms/config/${SELECTED}`, { cache: "no-store" })).json();
        if (!result.success) return;
        setLoad(current => current.state === "ready" ? { state: "ready", view: { ...current.view, connection: result.data.connection } } : current);
      } catch { /* keep the last known state */ }
    }, CONNECTION_REFRESH_MS);
    return () => clearInterval(timer);
  }, [ready]);

  if (access === "denied" || load.state === "denied") return (
    <div className="space-y-4 p-4 md:p-8">
      <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
      <p role="alert" className="flex items-start gap-2 text-sm text-muted-foreground"><ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{t("denied")}</p>
      <Button asChild variant="outline"><Link href="/settings">{t("backToSettings")}</Link></Button>
    </div>
  );

  const view = load.state === "ready" ? load.view : null;
  const failed = access === "error" || load.state === "failed";
  return (
    <div className="max-w-5xl space-y-6 p-4 md:px-8 md:py-6">
      <p className="text-xs text-muted-foreground">
        <Link href="/settings" className="hover:text-foreground">{t("breadcrumbSettings")}</Link>{` / ${t("title")}`}
      </p>
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
        <p className="text-[13px] text-muted-foreground">{t("subtitle")}</p>
      </div>
      {failed ? (
        <div role="alert" className="space-y-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{t("loadFailed")}</p>
          <Button variant="outline" onClick={() => access === "error" ? retry() : void fetchView()}>{t("retry")}</Button>
        </div>
      ) : access === "loading" || load.state === "loading" ? (
        <p role="status" className="py-8 text-center text-muted-foreground">{t("loading")}</p>
      ) : (
        <>
          <ul className="grid gap-4 md:grid-cols-3">{PROVIDERS.map(provider => <ProviderCard key={provider.id} provider={provider} view={view} />)}</ul>
          <div id="integration-config" className="scroll-mt-4">
            {view ? <ProviderConfigForm name={t(`${SELECTED}.name`)} view={view} onSaved={saved => setLoad({ state: "ready", view: saved })} /> : (
              <p role="alert" className="flex items-start gap-2 rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{t(`${SELECTED}.unavailable`)}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
