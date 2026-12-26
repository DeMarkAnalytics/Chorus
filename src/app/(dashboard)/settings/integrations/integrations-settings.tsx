"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { CircleCheck, Mail, MessagesSquare, ShieldAlert, type LucideIcon } from "lucide-react";
import { authFetch } from "@/lib/auth-client";
import { useWorkspaceUsersAccess } from "@/components/workspace-users-navigation";
import { ProviderConfigForm } from "@/components/integrations/provider-config-form";
import { providerIcon } from "@/components/integrations/provider-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ProviderConfigView } from "@/services/external-comms/config/service";

export interface ProviderEntry { id: string; displayName: string }

const CONNECTION_REFRESH_MS = 10_000;
const configUrl = (provider: string) => `/api/external-comms/config/${provider}`;

/** Without a view, the provider belongs to no or another workspace. */
type ProviderLoad = ProviderConfigView | "loading" | "failed" | undefined;
type Providers = Record<string, ProviderLoad>;
type Load = { state: "loading" | "failed" | "denied" } | { state: "ready"; providers: Providers };

class SignedOut extends Error {}

async function loadView(provider: string): Promise<ProviderConfigView | undefined> {
  const response = await authFetch(configUrl(provider), { cache: "no-store" });
  // Access was already confirmed, so a 403 here means the integration belongs to no or another workspace.
  if (response.status === 403) return;
  if (response.status === 401) throw new SignedOut();
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error("Could not load the provider");
  return result.data;
}

/** A failure belongs to this provider alone. Being signed out is thrown, because it applies to the whole page. */
async function loadProvider(provider: string): Promise<ProviderLoad> {
  try {
    return await loadView(provider);
  } catch (error) {
    if (error instanceof SignedOut) throw error;
    return "failed";
  }
}

const viewOf = (own: ProviderLoad) => typeof own === "object" ? own : undefined;

function ConnectionBadge({ view }: { view: ProviderConfigView }) {
  const t = useTranslations("integrations");
  if (view.connection === "connected") {
    const secrets = view.fields.filter(field => field.type === "secret");
    const envTokens = secrets.length > 0 && secrets.every(field => field.source === "env");
    return (
      <Badge className="bg-green-50 text-[11px] text-green-700 dark:bg-[#14281A] dark:text-[#6FD19A]">
        <CircleCheck aria-hidden="true" />{t(envTokens ? "connection.connectedEnv" : `${view.provider}.connected`)}
      </Badge>
    );
  }
  if (view.connection === "disabled") return <Badge variant="outline" className="bg-secondary text-[11px] text-muted-foreground">{t("connection.disabled")}</Badge>;
  return <Badge className="bg-amber-50 text-[11px] text-amber-700 dark:bg-[#2E2310] dark:text-[#F2C26B]">{t("connection.disconnected")}</Badge>;
}

function ProviderCard({ icon: Icon, name, description, selected = false, children }: {
  icon: LucideIcon; name: string; description: string; selected?: boolean; children?: ReactNode;
}) {
  return (
    <li>
      <Card className={cn("h-full gap-3.5 rounded-xl p-4 shadow-none", selected && "border-primary ring-1 ring-primary")}>
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><Icon className="size-[18px]" aria-hidden="true" /></span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{name}</p>
            <p className="text-xs text-muted-foreground">{description}</p>
          </div>
        </div>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-xs font-medium">{children}</div>
      </Card>
    </li>
  );
}

/** Shown as not available until a provider with the same ID is registered. */
const PLANNED_PROVIDERS = [{ id: "teams", icon: MessagesSquare }, { id: "email", icon: Mail }] as const;

function MissingProviderCard({ id, icon }: (typeof PLANNED_PROVIDERS)[number]) {
  const t = useTranslations("integrations");
  return (
    <ProviderCard icon={icon} name={t(`${id}.name`)} description={t("noSchema")}>
      <Badge variant="outline" className="bg-secondary text-[11px] text-muted-foreground">{t("notAvailable")}</Badge><span className="text-muted-foreground">{t("notInstalled")}</span>
    </ProviderCard>
  );
}

export function IntegrationsSettings({ providers }: { providers: ProviderEntry[] }) {
  const t = useTranslations("integrations");
  const { access, retry } = useWorkspaceUsersAccess();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [selectedId, setSelectedId] = useState(providers[0]?.id);

  // The IDs as text, so that a refresh of the server page does not load again and drop edits.
  const ids = providers.map(({ id }) => id).join();
  const fetchViews = useCallback(async () => {
    setLoad({ state: "loading" });
    try {
      const loaded = await Promise.all(ids.split(",").map(async id => [id, await loadProvider(id)] as const));
      const usable = loaded.filter(([, own]) => own !== "failed").map(([id]) => id);
      if (!usable.length) return setLoad({ state: "failed" });
      setLoad({ state: "ready", providers: Object.fromEntries(loaded) });
      setSelectedId(current => usable.includes(current) ? current : usable[0]);
    } catch {
      setLoad({ state: "denied" });
    }
  }, [ids]);
  useEffect(() => { if (access === "allowed") void fetchViews(); }, [access, fetchViews]);

  const setProvider = useCallback((id: string, change: (own: ProviderLoad) => ProviderLoad) => {
    setLoad(current => current.state === "ready"
      ? { ...current, providers: { ...current.providers, [id]: change(current.providers[id]) } } : current);
  }, []);
  const updateView = useCallback((id: string, change: (view: ProviderConfigView) => ProviderConfigView) => {
    setProvider(id, own => typeof own === "object" ? change(own) : own);
  }, [setProvider]);

  async function retryProvider(id: string) {
    setProvider(id, () => "loading");
    try {
      const own = await loadProvider(id);
      setProvider(id, () => own);
    } catch {
      setLoad({ state: "denied" });
    }
  }

  // A provider connects after a save returns, so its badge follows the live state. Only `connection` is replaced: edits stay.
  // A provider without a view has no badge to update.
  const liveIds = load.state === "ready" ? ids.split(",").filter(id => viewOf(load.providers[id])).join() : "";
  useEffect(() => {
    if (!liveIds) return;
    const timer = setInterval(async () => {
      if (document.hidden) return;
      await Promise.all(liveIds.split(",").map(async id => {
        const live = await loadView(id).catch(() => undefined); // keep the last known state
        if (live) updateView(id, view => ({ ...view, connection: live.connection }));
      }));
    }, CONNECTION_REFRESH_MS);
    return () => clearInterval(timer);
  }, [liveIds, updateView]);

  if (access === "denied" || load.state === "denied") return (
    <div className="space-y-4 p-4 md:p-8">
      <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
      <p role="alert" className="flex items-start gap-2 text-sm text-muted-foreground"><ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{t("denied")}</p>
      <Button asChild variant="outline"><Link href="/settings">{t("backToSettings")}</Link></Button>
    </div>
  );

  const loaded: Providers = load.state === "ready" ? load.providers : {};
  const selected = providers.find(({ id }) => id === selectedId);
  const view = selected && viewOf(loaded[selected.id]);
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
          <Button variant="outline" onClick={() => access === "error" ? retry() : void fetchViews()}>{t("retry")}</Button>
        </div>
      ) : access === "loading" || load.state === "loading" ? (
        <p role="status" className="py-8 text-center text-muted-foreground">{t("loading")}</p>
      ) : (
        <>
          <ul className="grid gap-4 md:grid-cols-3">
            {providers.map(({ id, displayName }) => {
              const own = loaded[id];
              return (
                <ProviderCard key={id} icon={providerIcon(id)} name={displayName} description={t(`${id}.description`)} selected={id === selectedId}>
                  {(own === "loading" || own === "failed") && <>
                    {own === "loading"
                      ? <span role="status" className="text-muted-foreground">{t("loading")}</span>
                      : <span role="alert" className="text-destructive">{t("loadFailed")}</span>}
                    {/* Not `disabled`, which would drop the keyboard focus. */}
                    <Button variant="outline" size="sm" className="aria-disabled:opacity-50" aria-disabled={own === "loading"}
                      onClick={() => { if (own === "failed") void retryProvider(id); }}>{t("retry")}</Button>
                  </>}
                  {typeof own === "object" && <><ConnectionBadge view={own} /><a href="#integration-config" className="text-primary hover:underline" onClick={() => setSelectedId(id)}>{t("configure")}</a></>}
                </ProviderCard>
              );
            })}
            {PLANNED_PROVIDERS.filter(planned => !providers.some(({ id }) => id === planned.id))
              .map(planned => <MissingProviderCard key={planned.id} {...planned} />)}
          </ul>
          {selected && <div id="integration-config" className="scroll-mt-4">
            {view ? <ProviderConfigForm key={selected.id} name={selected.displayName} view={view} onSaved={saved => updateView(selected.id, () => saved)} /> : (
              <p role="alert" className="flex items-start gap-2 rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{t(`${selected.id}.unavailable`)}
              </p>
            )}
          </div>}
        </>
      )}
    </div>
  );
}
