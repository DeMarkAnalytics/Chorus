"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Hash } from "lucide-react";
import { toast } from "sonner";
import { authFetch } from "@/lib/auth-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ProviderConfigView } from "@/services/external-comms/config/service";
import type { FieldView } from "@/services/external-comms/config/schema";
import type { LocalUserDto } from "@/types/local-user";
import { ConfigField, type UserOption } from "./config-field";
import { buildPatch, initialDrafts, type Draft, type Drafts, type LocalError } from "./form-state";
import { Notice } from "./notice";
import { translateServerMessage } from "./server-messages";

// `unconfirmed`: no usable answer came back, so the save may or may not have been applied.
// `superseded`: the config changed elsewhere, so the previous one may no longer be running.
interface Failure { message?: string; unconfirmed?: boolean; superseded?: boolean; fields: Record<string, string> }
type ApiError = { code?: string; message?: string; details?: { errors?: Record<string, string> } };

const USER_PAGE = 100;
const NOT_BOUND = "This integration is not available to this workspace";

async function loadUsers(): Promise<UserOption[]> {
  const users: UserOption[] = [];
  for (let page = 1; ; page += 1) {
    const response = await authFetch(`/api/workspace/users?page=${page}&pageSize=${USER_PAGE}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error("users");
    for (const user of result.data as LocalUserDto[]) {
      if (user.status === "active") users.push({ uuid: user.uuid, label: `${user.name ?? user.username} (${user.email})` });
    }
    if (result.data.length === 0 || page * USER_PAGE >= result.meta.total) return users;
  }
}

function sections(fields: FieldView[]): [string, FieldView[]][] {
  const groups = new Map<string, FieldView[]>();
  for (const field of fields) groups.set(field.section ?? "", [...groups.get(field.section ?? "") ?? [], field]);
  return [...groups];
}

export function ProviderConfigForm({ name, view, onSaved }: { name: string; view: ProviderConfigView; onSaved: (view: ProviderConfigView) => void }) {
  const t = useTranslations();
  const ti = useTranslations("integrations");
  const locale = useLocale();
  const [drafts, setDrafts] = useState<Drafts>(() => initialDrafts(view.fields));
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saving, setSaving] = useState(false);
  // Separate from `dirty`: an emptied default changes nothing on the server but must still be discardable.
  const [touched, setTouched] = useState(false);
  const [users, setUsers] = useState<UserOption[] | null>();
  const groups = useMemo(() => sections(view.fields), [view.fields]);
  const needsUsers = view.fields.some(field => field.mapValue === "user");
  const pending = useMemo(() => buildPatch(view.fields, drafts), [view.fields, drafts]);
  const dirty = Object.keys(pending.patch).length > 0 || Object.keys(pending.errors).length > 0;

  useEffect(() => {
    if (!needsUsers) return;
    let cancelled = false;
    loadUsers().then(list => { if (!cancelled) setUsers(list); }, () => { if (!cancelled) setUsers(null); });
    return () => { cancelled = true; };
  }, [needsUsers]);

  const localText = ({ code, ...values }: LocalError) => ti(`localErrors.${code}`, values as Record<string, string>);

  const change = useCallback((key: string, draft: Draft | undefined) => {
    setTouched(true);
    setDrafts(current => {
      const next = { ...current };
      if (draft === undefined) delete next[key];
      else next[key] = draft;
      return next;
    });
    setFailure(current => {
      if (!current?.fields[key]) return current;
      const fields = { ...current.fields };
      delete fields[key];
      return Object.keys(fields).length || current.message ? { ...current, fields } : null;
    });
  }, []);

  function reset(fields: FieldView[]) {
    setDrafts(initialDrafts(fields));
    setFailure(null);
    setTouched(false);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !dirty) return;
    const { patch, errors } = pending;
    if (Object.keys(errors).length) {
      setFailure({ fields: Object.fromEntries(Object.entries(errors).map(([key, error]) => [key, localText(error)])) });
      return;
    }
    setSaving(true);
    try {
      const response = await authFetch(`/api/external-comms/config/${view.provider}`, {
        method: "PUT", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fields: patch, updatedAt: view.updatedAt }),
      });
      const result = await response.json();
      if (response.ok && result.success) {
        reset(result.data.fields);
        onSaved(result.data);
        toast.success(ti("saved"));
        return;
      }
      const error = (result.error ?? {}) as ApiError;
      const known = new Set(view.fields.map(field => field.key));
      const fields = Object.fromEntries(Object.entries(error.details?.errors ?? {})
        .filter(([key]) => known.has(key)).map(([key, message]) => [key, translateServerMessage(message, ti)]));
      if (Object.keys(fields).length) setFailure({ fields });
      else if (response.status === 401) setFailure({ fields, message: ti("signInAgain") });
      else if (response.status === 403) setFailure({ fields, message: ti(error.message === NOT_BOUND ? `${view.provider}.unavailable` : "denied"), superseded: error.message === NOT_BOUND });
      else if (response.status < 500 && error.message) setFailure({ fields, message: translateServerMessage(error.message, ti), superseded: error.code === "CONFLICT" });
      else setFailure({ fields, unconfirmed: true });
    } catch {
      setFailure({ fields: {}, unconfirmed: true });
    } finally {
      setSaving(false);
    }
  }

  const errorCount = Object.keys(failure?.fields ?? {}).length;
  return (
    <Card className="gap-5 p-6 shadow-none">
      <form className="space-y-5" onSubmit={save} noValidate aria-label={ti("formLabel", { name })}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><Hash className="size-[18px]" aria-hidden="true" /></span>
          <div className="min-w-48 flex-1">
            <h2 className="text-base font-semibold text-foreground">{name}</h2>
            <p className="text-xs text-muted-foreground">{ti("hotReload")}</p>
          </div>
          <Badge variant="outline" className="bg-secondary font-mono text-[11px] text-muted-foreground">{`secretsWritable: ${view.secretsWritable}`}</Badge>
        </div>

        {failure?.unconfirmed ? <Notice tone="error" title={ti("unconfirmedTitle")}><p>{ti("unconfirmed")}</p></Notice> : failure && (
          <Notice tone="error" title={errorCount ? ti("notSavedFields", { count: errorCount }) : ti("notSaved")}>
            {failure.message ? <p>{failure.message}</p> : null}
            {failure.superseded ? null : <p>{errorCount ? ti("stillRunningFix", { name, count: errorCount }) : ti("stillRunning", { name })}</p>}
          </Notice>
        )}

        {groups.map(([section, fields]) => (
          <section key={section} className="space-y-[18px] border-t border-border pb-1 pt-5" aria-label={section ? t(`${section}.title`) : name}>
            {section && (
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-foreground">{t(`${section}.title`)}</h3>
                <p className="text-xs text-muted-foreground">{t(`${section}.help`)}</p>
              </div>
            )}
            {!view.secretsWritable && fields.some(field => field.type === "secret") && (
              <Notice tone="warning" title={ti("secretsDisabledTitle")}><p>{ti("secretsDisabled")}</p></Notice>
            )}
            <div className="grid gap-x-5 gap-y-[18px] md:grid-cols-2">
              {fields.map(field => (
                <ConfigField key={field.key} field={field} draft={drafts[field.key]} error={failure?.fields[field.key]} secretsWritable={view.secretsWritable}
                  users={users} disabled={saving} onChange={change} />
              ))}
            </div>
          </section>
        ))}

        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {view.updatedAt ? ti(view.updatedByName ? "lastSavedBy" : "lastSaved", {
              date: new Date(view.updatedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }), name: view.updatedByName ?? "",
            }) : ti("neverSaved")}
          </p>
          <Button type="button" variant="ghost" className="text-[13px] text-muted-foreground" disabled={saving || !(touched || failure)} onClick={() => reset(view.fields)}>{ti("discard")}</Button>
          <Button type="submit" className="text-[13px]" disabled={saving || !dirty}>{saving ? ti("saving") : ti("saveChanges")}</Button>
        </div>
      </form>
    </Card>
  );
}
