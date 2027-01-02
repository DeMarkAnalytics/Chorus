"use client";

import { useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleX, ExternalLink, GitPullRequest, KeyRound, Unplug } from "lucide-react";
import { toast } from "sonner";
import { authFetch } from "@/lib/auth-client";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { GitHostConnectionView } from "@/services/git-hosts/connection.service";
import { EnvBadge } from "./config-field";
import { Notice } from "./notice";

// `unconfirmed`: no usable answer came back, so the change may or may not have been applied.
type Failure = { message: string } | { unconfirmed: true };

export function GitHostForm({ name, view, onChanged }: { name: string; view: GitHostConnectionView; onChanged: (view: GitHostConnectionView) => void }) {
  const t = useTranslations("integrations.gitHosts");
  const ti = useTranslations("integrations");
  const tc = useTranslations("common");
  const locale = useLocale();
  const [token, setToken] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<"PUT" | "DELETE" | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const editing = !view.envVar && (!view.connected || replacing);

  function closeEditor() {
    setToken("");
    setReplacing(false);
    setFailure(null);
  }

  function failureText(status: number, code: unknown): Failure {
    if (status === 401) return { message: ti("signInAgain") };
    if (status === 403) return { message: ti("denied") };
    // The reason a token has the wrong shape differs per host.
    const key = code === "TOKEN_FORMAT" ? `${view.hostId}.tokenFormat` : `errors.${String(code)}`;
    return typeof code === "string" && t.has(key) ? { message: t(key, { name }) } : { unconfirmed: true };
  }

  async function send(method: "PUT" | "DELETE") {
    if (busy) return;
    setBusy(method);
    setFailure(null);
    try {
      const response = await authFetch(`/api/git-hosts/${view.hostId}/connection`, {
        method, cache: "no-store", ...(method === "PUT" && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }),
      });
      const result = await response.json();
      if (response.ok && result.success) {
        closeEditor();
        onChanged(result.data);
        toast.success(t(method === "PUT" ? "saved" : "disconnected", { name }));
      } else setFailure(failureText(response.status, result.error?.code));
    } catch {
      setFailure({ unconfirmed: true });
    } finally {
      setBusy(null);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (token.trim()) void send("PUT");
  }

  const date = (value: string) => new Date(value).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const problem = view.envVar && view.problem === "auth" ? "authOnServer" : view.problem;
  const facts = view.connected ? [
    [t("connectedAs"), view.account],
    [t("lastRead"), view.lastOkAt && date(view.lastOkAt)],
    [t("expires"), view.tokenExpiresAt && date(view.tokenExpiresAt)],
  ].filter((fact): fact is [string, string] => !!fact[1]) : [];

  return (
    <Card className="gap-5 p-6 shadow-none">
      <form className="space-y-5" onSubmit={submit} noValidate aria-label={ti("formLabel", { name })}>
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><GitPullRequest className="size-[18px]" aria-hidden="true" /></span>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-foreground">{name}</h3>
            <p className="text-xs text-muted-foreground">{t("formHelp")}</p>
          </div>
        </div>

        {failure && ("unconfirmed" in failure
          ? <Notice tone="error" title={ti("unconfirmedTitle")}><p>{ti("unconfirmed")}</p></Notice>
          : <Notice tone="error" title={ti("notSaved")}><p>{failure.message}</p>{view.connected && <p>{t("unchanged")}</p>}</Notice>)}
        {view.problem && <Notice tone="warning" title={t("problemTitle", { name })}><p>{t(`problems.${problem}`, { name, variable: view.envVar ?? "" })}</p></Notice>}
        {!view.secretsWritable && !view.envVar && <Notice tone="warning" title={ti("secretsDisabledTitle")}><p>{t("errors.SECRETS_UNAVAILABLE")}</p></Notice>}

        {view.missingPermissions.length > 0 && (
          <Notice tone="warning" title={t("missing.title")}>
            <div className="space-y-1.5">
              <p>{t("missing.text", { count: view.missingPermissions.length })}</p>
              <ul className="space-y-1">
                {view.missingPermissions.map(id => (
                  <li key={id} className="flex items-start gap-1.5">
                    <CircleX className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                    <span>{t.has(`${view.hostId}.permissions.${id}`) ? t.rich(`${view.hostId}.permissions.${id}`, { b: name => <strong className="font-semibold">{name}</strong> }) : id}</span>
                  </li>
                ))}
              </ul>
              <p>
                {t("missing.next", { name, count: view.missingPermissions.length })}{" "}
                {view.permissionsHelpUrl && (
                  <a href={view.permissionsHelpUrl} target="_blank" rel="noopener noreferrer" className="font-semibold max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
                    <span className="underline underline-offset-2">{t("missing.help")}</span><ExternalLink className="ml-1 inline size-3" aria-hidden="true" />
                  </a>
                )}
              </p>
            </div>
          </Notice>
        )}

        {facts.length > 0 && (
          <dl className="grid gap-x-5 gap-y-3 border-t border-border pt-5 sm:grid-cols-3">
            {facts.map(([label, value]) => (
              <div key={label} className="min-w-0 space-y-0.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="break-words text-[13px] font-medium text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        )}

        {editing && (
          <div className="space-y-2 border-t border-border pt-5">
            <Label htmlFor="git-host-token" className="text-[13px]">{t(view.connected ? "newToken" : "token")}</Label>
            <Input id="git-host-token" type="password" autoComplete="new-password" spellCheck={false} autoFocus={replacing} aria-describedby="git-host-token-help"
              className="bg-card font-mono text-[13px] md:text-[13px] dark:bg-background" value={token} disabled={!!busy || !view.secretsWritable} onChange={event => setToken(event.target.value)} />
            <div id="git-host-token-help" className="space-y-1 text-xs text-muted-foreground">
              <p>{t(`${view.hostId}.tokenHelp`)}</p>
              <p>{ti("savedEncrypted")}</p>
            </div>
          </div>
        )}

        {view.envVar ? (
          <div className="space-y-2 border-t border-border pt-5">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[13px] font-medium text-foreground">{t("token")}</p>
              <EnvBadge name={view.envVar} />
            </div>
            <p className="text-xs text-muted-foreground">{t("setOnServer", { variable: view.envVar })}</p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {view.connected && !replacing && (
              <>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button type="button" variant="ghost" disabled={!!busy}
                      className="text-[13px] text-destructive hover:bg-destructive/10 hover:text-destructive dark:text-[#F28B8B] dark:hover:bg-destructive/20 dark:hover:text-[#F28B8B]">
                      <Unplug className="size-3.5" aria-hidden="true" />{t(busy === "DELETE" ? "disconnecting" : "disconnect")}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t("disconnectTitle", { name })}</AlertDialogTitle>
                      <AlertDialogDescription>{t("disconnectBody", { name })}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
                      <AlertDialogAction onClick={() => void send("DELETE")}>{t("disconnect")}</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
                <Button key="replace" type="button" variant="outline" className="bg-card text-[13px]" disabled={!!busy || !view.secretsWritable} onClick={() => { setFailure(null); setReplacing(true); }}>
                  <KeyRound className="size-3.5" aria-hidden="true" />{t("replace")}
                </Button>
              </>
            )}
            {replacing && <Button type="button" variant="ghost" className="text-[13px] text-muted-foreground" disabled={!!busy} onClick={closeEditor}>{tc("cancel")}</Button>}
            {editing && (
              <Button key="connect" type="submit" className="text-[13px]" disabled={!!busy || !view.secretsWritable || !token.trim()}>
                {t(busy === "PUT" ? "checking" : view.connected ? "replace" : "connect")}
              </Button>
            )}
          </div>
        )}
      </form>
    </Card>
  );
}
