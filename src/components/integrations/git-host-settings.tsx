"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CircleCheck, EyeOff, GitPullRequest } from "lucide-react";
import { authFetch } from "@/lib/auth-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { GitHostConnectionView } from "@/services/git-hosts/connection.service";
import { GitHostForm } from "./git-host-form";
import { ProviderCard } from "./provider-card";

export interface GitHostEntry { id: string; displayName: string }
type Load = { state: "loading" } | { state: "failed" } | { state: "ready"; views: Record<string, GitHostConnectionView> };

async function loadView(hostId: string): Promise<GitHostConnectionView> {
  const response = await authFetch(`/api/git-hosts/${hostId}/connection`, { cache: "no-store" });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error("Could not load the Git host");
  return result.data;
}

function StatusBadge({ view }: { view: GitHostConnectionView }) {
  const t = useTranslations("integrations.gitHosts");
  if (view.problem) return <Badge className="bg-amber-50 text-[11px] text-amber-700 dark:bg-[#2E2310] dark:text-[#F2C26B]">{t("problem")}</Badge>;
  if (!view.connected) return <Badge variant="outline" className="bg-secondary text-[11px] text-muted-foreground">{t("notConnected")}</Badge>;
  // The server checks a token from the environment by itself, some minutes after it starts.
  if (view.envVar && !view.account && !view.lastOkAt) return <Badge variant="outline" className="bg-secondary text-[11px] text-muted-foreground">{t("notChecked")}</Badge>;
  return <Badge className="bg-green-50 text-[11px] text-green-700 dark:bg-[#14281A] dark:text-[#6FD19A]"><CircleCheck aria-hidden="true" />{t("connected")}</Badge>;
}

/** The "Git hosts" group of Settings > Integrations. Render it only for a workspace admin. */
export function GitHostSettings({ hosts }: { hosts: GitHostEntry[] }) {
  const t = useTranslations("integrations");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [selectedId, setSelectedId] = useState(hosts[0]?.id);

  // The IDs as text, so that a refresh of the server page does not load again and drop a typed token.
  const ids = hosts.map(({ id }) => id).join();
  const fetchViews = useCallback(async () => {
    setLoad({ state: "loading" });
    try {
      setLoad({ state: "ready", views: Object.fromEntries(await Promise.all(ids.split(",").filter(Boolean).map(async id => [id, await loadView(id)] as const))) });
    } catch {
      setLoad({ state: "failed" });
    }
  }, [ids]);
  useEffect(() => { void fetchViews(); }, [fetchViews]);

  const selected = hosts.find(({ id }) => id === selectedId);
  return (
    <section aria-labelledby="git-hosts-title" className="space-y-4">
      <div className="space-y-0.5">
        <h2 id="git-hosts-title" className="text-base font-semibold text-foreground">{t("gitHosts.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("gitHosts.help")}</p>
      </div>
      {load.state === "loading" ? (
        <p role="status" className="py-8 text-center text-muted-foreground">{t("loading")}</p>
      ) : load.state === "failed" ? (
        <div role="alert" className="space-y-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{t("gitHosts.loadFailed")}</p>
          <Button variant="outline" onClick={() => void fetchViews()}>{t("retry")}</Button>
        </div>
      ) : (
        <div className="space-y-6">
          <ul className="grid gap-4 md:grid-cols-3">
            {hosts.map(({ id, displayName }) => (
              <ProviderCard key={id} icon={GitPullRequest} name={displayName} description={t("gitHosts.description")} selected={id === selectedId}>
                <div className="flex flex-col items-start gap-1.5">
                  <StatusBadge view={load.views[id]} />
                  {load.views[id].missingPermissions.length > 0 && (
                    <Badge className="bg-amber-50 text-[11px] text-amber-700 dark:bg-[#2E2310] dark:text-[#F2C26B]"><EyeOff aria-hidden="true" />{t("gitHosts.checksUnreadable")}</Badge>
                  )}
                </div>
                <a href="#git-host-config" className="self-start pt-0.5 text-primary hover:underline" onClick={() => setSelectedId(id)}>{t("configure")}</a>
              </ProviderCard>
            ))}
          </ul>
          {selected && (
            <div id="git-host-config" className="scroll-mt-4">
              <GitHostForm key={selected.id} name={selected.displayName} view={load.views[selected.id]}
                onChanged={view => setLoad(current => current.state === "ready" ? { state: "ready", views: { ...current.views, [view.hostId]: view } } : current)} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
