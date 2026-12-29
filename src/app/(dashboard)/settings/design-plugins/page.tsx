"use client";

import { copyText } from "@/lib/copy-text";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeft, Copy, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { authFetch } from "@/lib/auth-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { DesignPluginConfigDto } from "@/services/design-plugins/config.service";
import type { CredentialStatus, CredentialStatusWithActor as LinkedActor } from "@/services/design-plugins/credential.service";
import type { AgentConnectionHint } from "@/services/design-plugins/provider";

interface ProviderView {
  id: string;
  displayName: string;
  enabled: boolean;
  config?: Record<string, unknown>;
  credential: CredentialStatus;
  connection: AgentConnectionHint | null;
}
interface ProvidersData { canConfigure: boolean; credentialStorage: boolean; providers: ProviderView[] }

type ApiFailure = { code?: string; message?: string };

async function request<Result>(url: string, init?: RequestInit): Promise<Result> {
  const response = await authFetch(url, { cache: "no-store", ...init });
  const result = await response.json();
  if (!response.ok || !result.success) throw result.error ?? {};
  return result.data;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

function useErrorText() {
  const t = useTranslations("designPlugins");
  // Server messages for validation and storage problems are written for the user; other codes get a generic text.
  return (error: unknown) => {
    const { code, message } = (error ?? {}) as ApiFailure;
    if (code === "FORBIDDEN") return t("needsAdmin");
    if ((code === "VALIDATION_ERROR" || code === "SERVICE_UNAVAILABLE" || code === "CONFLICT") && message) return message;
    return t("requestFailed");
  };
}

// How a stored provider config appears in the two admin fields.
function configFields(config: Record<string, unknown> = {}) {
  const { mcpUrl, ...rest } = config;
  return {
    mcpUrl: typeof mcpUrl === "string" ? mcpUrl : "",
    rest: Object.keys(rest).length ? JSON.stringify(rest, null, 2) : "",
  };
}

function ProviderAdminCard({ provider, credentialRevision, onChanged, onCredentialsChanged }: {
  provider: ProviderView;
  credentialRevision: number;
  onChanged: () => unknown;
  onCredentialsChanged: (providerId: string) => void;
}) {
  const t = useTranslations("designPlugins");
  const errorText = useErrorText();
  const initial = configFields(provider.config);
  const [mcpUrl, setMcpUrl] = useState(initial.mcpUrl);
  const [rest, setRest] = useState(initial.rest);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [actors, setActors] = useState<LinkedActor[]>([]);

  useEffect(() => {
    let ignore = false;
    let retryToast: string | number | undefined;
    async function loadActors() {
      if (ignore) return;
      try {
        const data = await request<{ credentials: LinkedActor[] }>(`/api/design/credentials/${provider.id}?actors=all`);
        if (!ignore) setActors(data.credentials);
      } catch {
        if (!ignore) {
          const toastId = toast.error(t("linkedTokens"), {
            description: t("requestFailed"),
            duration: Infinity,
            dismissible: false,
            closeButton: false,
            action: {
              label: t("retry"),
              onClick: () => {
                if (retryToast !== toastId) return;
                retryToast = undefined;
                void loadActors();
              },
            },
          });
          retryToast = toastId;
        }
      }
    }
    void loadActors();
    return () => {
      ignore = true;
      if (retryToast !== undefined) toast.dismiss(retryToast);
    };
  }, [provider.id, credentialRevision, t]);

  // Resolves to the settings as stored, or to undefined when the request was refused.
  async function put(body: { enabled?: boolean; config?: Record<string, unknown> }) {
    setSaving(true);
    setError("");
    try {
      const saved = await request<DesignPluginConfigDto>(`/api/design/config/${provider.id}`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(body) });
      toast.success(t("saved"));
      onChanged();
      return saved;
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setSaving(false);
    }
  }

  async function saveConfig(event: FormEvent) {
    event.preventDefault();
    let parsed: unknown = {};
    if (rest.trim()) {
      try { parsed = JSON.parse(rest); } catch { setError(t("invalidJson")); return; }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { setError(t("invalidJson")); return; }
    }
    const saved = await put({ config: { ...(parsed as Record<string, unknown>), ...(mcpUrl.trim() ? { mcpUrl: mcpUrl.trim() } : {}) } });
    if (!saved) return;
    // The server normalises addresses when it stores them. Show the stored text in each field,
    // unless the admin has typed in it since the click (`mcpUrl` and `rest` are the submitted text here).
    const stored = configFields(saved.config);
    setMcpUrl((now) => (now === mcpUrl ? stored.mcpUrl : now));
    setRest((now) => (now === rest ? stored.rest : now));
  }

  async function revokeActor(actor: LinkedActor) {
    try {
      await request(`/api/design/credentials/${provider.id}?actorType=${actor.actorType}&actorUuid=${encodeURIComponent(actor.actorUuid)}`, { method: "DELETE" });
      toast.success(t("revoked"));
      onCredentialsChanged(provider.id);
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>{provider.displayName}</CardTitle>
          <CardDescription>{provider.enabled ? t("enabledState") : t("disabledState")}</CardDescription>
        </div>
        <Button variant={provider.enabled ? "outline" : "default"} size="sm" disabled={saving}
          aria-label={`${provider.enabled ? t("disable") : t("enable")} ${provider.displayName}`}
          onClick={() => void put({ enabled: !provider.enabled })}>
          {provider.enabled ? t("disable") : t("enable")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <form className="space-y-3" onSubmit={saveConfig}>
          <div className="space-y-1.5">
            <Label htmlFor={`mcp-url-${provider.id}`}>{t("mcpUrl")}</Label>
            <Input id={`mcp-url-${provider.id}`} value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="https://" />
            <p className="text-xs text-muted-foreground">{t("mcpUrlHint")}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`config-${provider.id}`}>{t("otherConfig")}</Label>
            <Textarea id={`config-${provider.id}`} value={rest} onChange={(e) => setRest(e.target.value)} rows={4} className="font-mono text-xs" />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" size="sm" disabled={saving}>{t("saveConfig")}</Button>
        </form>
        <div className="space-y-2">
          <h3 className="text-sm font-medium">{t("linkedTokens")}</h3>
          {actors.length === 0 ? <p className="text-sm text-muted-foreground">{t("noLinkedTokens")}</p> : (
            <ul className="divide-y rounded-md border">
              {actors.map((actor) => (
                <li key={`${actor.actorType}:${actor.actorUuid}`} className="flex flex-wrap items-center justify-between gap-2 p-2 text-sm">
                  <span>{actor.actorName ?? actor.actorUuid} <Badge variant="secondary">{actor.actorType === "agent" ? t("actorAgent") : t("actorUser")}</Badge> <Badge variant="outline">{actor.scope === "write" ? t("scopeWrite") : t("scopeRead")}</Badge></span>
                  <Button size="sm" variant="outline" aria-label={`${t("revokeToken")} ${actor.actorName ?? actor.actorUuid}`} onClick={() => void revokeActor(actor)}>{t("revokeToken")}</Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function TokenCard({ provider, storageAvailable, onCredentialsChanged }: {
  provider: ProviderView;
  storageAvailable: boolean;
  onCredentialsChanged: (providerId: string) => void;
}) {
  const t = useTranslations("designPlugins");
  const locale = useLocale();
  const errorText = useErrorText();
  const [token, setToken] = useState("");
  const [scope, setScope] = useState<"read" | "write">(provider.credential.scope ?? "read");
  const [expiresAt, setExpiresAt] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const status = provider.credential;
  const expectedBaseUrl = provider.id === "openpencil" && typeof provider.config?.baseUrl === "string" ? provider.config.baseUrl : undefined;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!token.trim()) return;
    setSaving(true);
    setError("");
    try {
      await request(`/api/design/credentials/${provider.id}`, {
        method: "PUT", headers: JSON_HEADERS,
        body: JSON.stringify({ token, scope, expectedBaseUrl, ...(expiresAt ? { expiresAt: new Date(`${expiresAt}T23:59:59`).toISOString() } : {}) }),
      });
      setToken("");
      setExpiresAt("");
      toast.success(t("tokenSaved"));
      onCredentialsChanged(provider.id);
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setSaving(false);
    }
  }

  async function revoke() {
    setError("");
    try {
      await request(`/api/design/credentials/${provider.id}`, { method: "DELETE" });
      toast.success(t("revoked"));
      onCredentialsChanged(provider.id);
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{provider.displayName}</CardTitle>
        <CardDescription>
          {status.linked
            ? t("linkedAs", { scope: status.scope === "write" ? t("scopeWrite") : t("scopeRead") })
            : t("notLinked")}
          {status.expiresAt ? ` · ${t("expiresOn", { date: new Date(status.expiresAt).toLocaleDateString(locale) })}` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={save}>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={`token-${provider.id}`}>{t("token")}</Label>
            {expectedBaseUrl && <p className="break-all text-xs text-muted-foreground">{expectedBaseUrl}</p>}
            <Input id={`token-${provider.id}`} type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`scope-${provider.id}`}>{t("scope")}</Label>
            <select id={`scope-${provider.id}`} value={scope} onChange={(e) => setScope(e.target.value as "read" | "write")}
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm">
              <option value="read">{t("scopeRead")}</option>
              <option value="write">{t("scopeWrite")}</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`expires-${provider.id}`}>{t("expiresOptional")}</Label>
            <Input id={`expires-${provider.id}`} type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
          </div>
          {!storageAvailable && <p role="alert" className="text-sm text-destructive sm:col-span-2">{t("storageUnavailable")}</p>}
          {error && <p role="alert" className="text-sm text-destructive sm:col-span-2">{error}</p>}
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" size="sm" disabled={saving || !token.trim() || !storageAvailable}>{status.linked ? t("replaceToken") : t("saveToken")}</Button>
            {status.scope !== null && <Button type="button" size="sm" variant="outline" onClick={() => void revoke()}>{t("revokeToken")}</Button>}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function CopyLine({ label, text }: { label: string; text: string }) {
  const t = useTranslations("designPlugins");
  const common = useTranslations("common");

  async function copy() {
    try {
      await copyText(text);
      toast.success(t("copied"));
    } catch {
      toast.error(common("copyFailed"));
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <Button type="button" size="sm" variant="ghost" aria-label={`${t("copy")} ${label}`}
          onClick={copy}>
          <Copy className="size-3.5" aria-hidden="true" />{t("copy")}
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-md bg-muted p-2 text-xs" data-testid={`setup-${label}`}>{text}</pre>
    </div>
  );
}

function ConnectCard({ provider }: { provider: ProviderView }) {
  const t = useTranslations("designPlugins");
  const hint = provider.connection;
  if (!hint) return null;
  const auth = hint.auth === "oauth" ? t("authOauth") : hint.auth === "bearer" ? t("authBearer") : t("authNone");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{provider.displayName}</CardTitle>
        <CardDescription>{t("connectServer", { name: hint.serverName })}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">{t("transport")}</dt><dd>{hint.transport}</dd>
          {hint.url && <><dt className="text-muted-foreground">{t("url")}</dt><dd className="break-all">{hint.url}</dd></>}
          {hint.command && <><dt className="text-muted-foreground">{t("command")}</dt><dd className="break-all font-mono text-xs">{hint.command.join(" ")}</dd></>}
          <dt className="text-muted-foreground">{t("auth")}</dt><dd>{auth}{hint.credential ? ` — ${t("usesOwnToken")}` : ""}</dd>
        </dl>
        {hint.preconditions?.length ? (
          <div>
            <h3 className="text-xs font-medium text-muted-foreground">{t("preconditions")}</h3>
            <ul className="list-disc pl-5">{hint.preconditions.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        ) : null}
        {hint.setup?.claudeCode && <CopyLine label="Claude Code" text={hint.setup.claudeCode} />}
        {hint.setup?.codex && <CopyLine label="Codex" text={hint.setup.codex} />}
        {hint.docsUrl && /^https?:\/\//i.test(hint.docsUrl) && <a href={hint.docsUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">{t("docs")}</a>}
      </CardContent>
    </Card>
  );
}

export default function DesignPluginsSettingsPage() {
  const t = useTranslations("designPlugins");
  const errorText = useErrorText();
  const [data, setData] = useState<ProvidersData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [credentialRevisions, setCredentialRevisions] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    try {
      setData(await request<ProvidersData>("/api/design/providers"));
      setError(null);
    } catch (caught) {
      setError(caught);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  function refreshCredentials(providerId: string) {
    setCredentialRevisions((revisions) => ({ ...revisions, [providerId]: (revisions[providerId] ?? 0) + 1 }));
    void load();
  }

  const enabled = data?.providers.filter((p) => p.enabled) ?? [];

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-4 md:p-8">
      <Link href="/settings" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden="true" />{t("backToSettings")}
      </Link>
      <div>
        <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>
      {loading ? <p role="status" className="py-8 text-center text-muted-foreground">{t("loading")}</p>
        : error != null || !data ? (
          <div role="alert" className="space-y-3 rounded-lg border border-destructive/40 p-4">
            <p className="text-sm text-destructive">{errorText(error)}</p>
            <Button variant="outline" onClick={() => { setLoading(true); void load(); }}>{t("retry")}</Button>
          </div>
        ) : (
          <>
            <section className="space-y-3" aria-labelledby="dp-admin">
              <h2 id="dp-admin" className="text-lg font-semibold">{t("adminTitle")}</h2>
              {!data.canConfigure ? (
                <p role="note" className="flex items-start gap-2 rounded-lg border border-border p-4 text-sm text-muted-foreground">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{t("needsAdmin")}
                </p>
              ) : data.providers.length === 0 ? <p className="text-sm text-muted-foreground">{t("noProviders")}</p>
                : data.providers.map((p) => (
                  <ProviderAdminCard key={p.id} provider={p} credentialRevision={credentialRevisions[p.id] ?? 0}
                    onChanged={load} onCredentialsChanged={refreshCredentials} />
                ))}
            </section>

            {data.canConfigure && (
              <section className="space-y-3" aria-labelledby="dp-tokens">
                <h2 id="dp-tokens" className="text-lg font-semibold">{t("tokensTitle")}</h2>
                <p className="text-sm text-muted-foreground">{t("tokensDesc")}</p>
                {enabled.length === 0 ? <p className="text-sm text-muted-foreground">{t("noEnabled")}</p>
                  : enabled.map((p) => <TokenCard key={JSON.stringify([p.id, p.config?.baseUrl])} provider={p}
                    storageAvailable={data.credentialStorage} onCredentialsChanged={refreshCredentials} />)}
              </section>
            )}

            <section className="space-y-3" aria-labelledby="dp-connect">
              <h2 id="dp-connect" className="text-lg font-semibold">{t("connectTitle")}</h2>
              <p className="text-sm text-muted-foreground">{t("connectDesc")}</p>
              {enabled.length === 0 ? <p className="text-sm text-muted-foreground">{t("noEnabled")}</p>
                : enabled.map((p) => <ConnectCard key={p.id} provider={p} />)}
            </section>
          </>
        )}
    </div>
  );
}
