"use client";

import { memo, useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight, CircleAlert, KeyRound, Lock, Plus, ShieldCheck, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { FieldView } from "@/services/external-comms/config/schema";
import { asText, newRow, type Draft, type MapRow } from "./form-state";

export interface UserOption { uuid: string; label: string }

interface FieldProps {
  field: FieldView;
  draft: Draft | undefined;
  error?: string;
  secretsWritable: boolean;
  // undefined while loading; null when the list could not be loaded, and the map then takes user UUIDs as text.
  users: UserOption[] | null | undefined;
  disabled: boolean;
  onChange: (key: string, draft: Draft | undefined) => void;
}

const INPUT = "bg-card text-[13px] md:text-[13px] dark:bg-background";
const LOCKED = "border-border bg-secondary text-muted-foreground dark:bg-secondary";
const WARN = "text-amber-700 dark:text-[#F2C26B]";
// The dark destructive token is about 3.3:1 on the card, so dark uses the error text of the notices.
const REMOVE = "text-[13px] text-destructive hover:bg-destructive/10 hover:text-destructive dark:text-[#F28B8B] dark:hover:bg-destructive/20 dark:hover:text-[#F28B8B]";

// i18n keys next to the field's own label, e.g. integrations.slack.identityMap.keyLabel.
const sibling = (field: FieldView, name: string) => field.labelKey.replace(/\.label$/, `.${name}`);

export function EnvBadge({ name }: { name: string }) {
  const t = useTranslations("integrations");
  return (
    <Badge variant="outline" className="h-auto max-w-full shrink whitespace-normal break-all border-blue-200 bg-blue-50 text-[11px] text-blue-700 dark:border-[#24406E] dark:bg-[#14213A] dark:text-[#8DB4FF]">
      <Lock aria-hidden="true" />{t("envOverrideNamed", { name })}
    </Badge>
  );
}

function MapEditor({ field, rows, users, disabled, invalid, describedBy, onChange }: {
  field: FieldView; rows: MapRow[]; users: UserOption[] | null | undefined; disabled: boolean; invalid: boolean; describedBy: string; onChange: (rows: MapRow[]) => void;
}) {
  const t = useTranslations();
  const keyLabel = t(sibling(field, "keyLabel"));
  const valueLabel = t(sibling(field, "valueLabel"));
  const update = (id: number, change: Partial<MapRow>) => onChange(rows.map(row => row.id === id ? { ...row, ...change } : row));
  return (
    <div role="group" aria-label={t(field.labelKey)} aria-describedby={describedBy} className="space-y-2.5">
      {rows.length > 0 && (
        <div aria-hidden="true" className="flex gap-[34px] pr-[42px] text-[11px] font-semibold text-muted-foreground">
          <span className="flex-1">{keyLabel}</span><span className="flex-1">{valueLabel}</span>
        </div>
      )}
      {rows.map((row, index) => {
        const position = { row: index + 1 };
        const known = users?.some(user => user.uuid === row.value.toLowerCase());
        return (
          <div key={row.id} className="flex items-center gap-2.5">
            <Input className={cn(INPUT, "flex-1 font-mono")} value={row.key} disabled={disabled} aria-invalid={invalid}
              aria-label={t("integrations.rowLabel", { ...position, label: keyLabel })} onChange={event => update(row.id, { key: event.target.value })} />
            <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            {field.mapValue === "user" && users !== null ? (
              <Select value={!users ? "" : known ? row.value.toLowerCase() : row.value} disabled={disabled || !users} onValueChange={value => update(row.id, { value })}>
                <SelectTrigger className={cn(INPUT, "min-w-0 flex-1 dark:hover:bg-background")} aria-invalid={invalid} aria-label={t("integrations.rowLabel", { ...position, label: valueLabel })}>
                  <SelectValue placeholder={t(users ? "integrations.selectUser" : "integrations.loadingUsers")} />
                </SelectTrigger>
                <SelectContent>
                  {row.value && !known && <SelectItem value={row.value}>{row.value}</SelectItem>}
                  {users?.map(user => <SelectItem key={user.uuid} value={user.uuid}>{user.label}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <Input className={cn(INPUT, "flex-1 font-mono")} value={row.value} disabled={disabled} aria-invalid={invalid}
                aria-label={t("integrations.rowLabel", { ...position, label: valueLabel })} onChange={event => update(row.id, { value: event.target.value })} />
            )}
            <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" disabled={disabled}
              aria-label={t("integrations.removeRow", position)} onClick={() => onChange(rows.filter(item => item.id !== row.id))}>
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        );
      })}
      <Button type="button" variant="ghost" size="sm" className="text-[13px] text-muted-foreground" disabled={disabled} onClick={() => onChange([...rows, newRow()])}>
        <Plus className="size-3.5" aria-hidden="true" />{t("integrations.addMapping")}
      </Button>
    </div>
  );
}

// A read-only field cannot size itself to its text. This hidden copy, at the largest size the input uses, gives the field
// that width as its basis, so the buttons wrap below before the text is cut; the field can still shrink on a narrow row.
// The input fills the cell without adding its own default width of about 20 characters.
const SIZED = "relative grid min-w-0 grow grid-cols-[minmax(0,1fr)] *:col-start-1 *:row-start-1 [&>input]:w-0 [&>input]:min-w-full";
function Sizer({ text, className }: { text: string; className?: string }) {
  return <span aria-hidden="true" className={cn("invisible h-0 overflow-hidden whitespace-pre border border-transparent px-3 text-[length:max(16px,1rem)]", className)}>{text}</span>;
}

function SecretEditor({ field, id, draft, writable, disabled, invalid, describedBy, onChange }: {
  field: FieldView; id: string; draft: string | null | undefined; writable: boolean; disabled: boolean; invalid: boolean; describedBy: string; onChange: (draft: string | null | undefined) => void;
}) {
  const t = useTranslations();
  const label = t(field.labelKey);
  // Remove and Keep token replace each other, so focus follows: Keep token takes it when it appears and hands it back once.
  const removeButton = useRef<HTMLButtonElement>(null);
  const handBack = useRef(false);
  useEffect(() => {
    if (!handBack.current || draft === null) return;
    handBack.current = false;
    removeButton.current?.focus();
  }, [draft]);
  if (draft === null) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <div className={SIZED}>
          <Sizer text={t("integrations.tokenRemoveOnSave")} className="pl-8 font-medium" />
          <Trash2 className={cn("absolute left-3 top-1/2 size-[13px] -translate-y-1/2", WARN)} aria-hidden="true" />
          <Input id={id} readOnly aria-invalid={invalid} aria-describedby={describedBy} value={t("integrations.tokenRemoveOnSave")}
            className={cn(INPUT, WARN, "border-amber-200 bg-amber-50 pl-8 font-medium dark:border-[#5A4216] dark:bg-[#2E2310] dark:aria-invalid:border-destructive")} />
        </div>
        {/* Keyed so it mounts fresh instead of reusing the Replace button, which would skip autoFocus. */}
        <Button key="keep" type="button" variant="ghost" autoFocus className="text-[13px] text-muted-foreground" disabled={disabled}
          aria-label={t("integrations.keepNamed", { label })} onClick={() => { handBack.current = true; onChange(undefined); }}>{t("integrations.keepToken")}</Button>
      </div>
    );
  }
  if (draft !== undefined) {
    return (
      <div className="flex items-center gap-2">
        <Input id={id} type="password" autoComplete="new-password" spellCheck={false} autoFocus className={cn(INPUT, "flex-1 font-mono")} value={draft} disabled={disabled}
          placeholder={t(sibling(field, "placeholder"))} aria-invalid={invalid} aria-describedby={describedBy} onChange={event => onChange(event.target.value)} />
        <Button type="button" variant="ghost" className="text-[13px] text-muted-foreground" disabled={disabled} onClick={() => onChange(undefined)}>{t("common.cancel")}</Button>
      </div>
    );
  }
  const value = field.isSet ? `••••••••••••  ${t("integrations.tokenSet")}` : t("integrations.tokenNotSet");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className={SIZED}>
        <Sizer text={value} className={cn(field.isSet && "sm:pr-40")} />
        <Input id={id} readOnly disabled={!writable} aria-invalid={invalid} aria-describedby={describedBy} value={value}
          className={cn(INPUT, "text-muted-foreground", field.isSet && "sm:pr-40", !writable && `${LOCKED} disabled:opacity-60`)} />
        {field.isSet && (
          <Badge className="absolute right-3 top-1/2 hidden -translate-y-1/2 bg-green-50 text-[11px] text-green-700 sm:inline-flex dark:bg-[#14281A] dark:text-[#6FD19A]">
            <ShieldCheck aria-hidden="true" />{t("integrations.storedEncrypted")}
          </Badge>
        )}
      </div>
      <Button type="button" variant="outline" className="bg-card text-[13px]" disabled={disabled || !writable}
        aria-label={t(field.isSet ? "integrations.replaceNamed" : "integrations.setNamed", { label })} onClick={() => onChange("")}>
        <KeyRound className="size-3.5" aria-hidden="true" />{t(field.isSet ? "integrations.replace" : "integrations.setToken")}
      </Button>
      {/* Clearing needs no CHORUS_SECRETS_KEY, so this stays enabled when Replace is not. */}
      {field.source === "stored" && (
        <Button ref={removeButton} type="button" variant="ghost" className={REMOVE} disabled={disabled}
          aria-label={t("integrations.removeNamed", { label })} onClick={() => onChange(null)}>
          <Trash2 className="size-3.5" aria-hidden="true" />{t("integrations.remove")}
        </Button>
      )}
    </div>
  );
}

// Memoized: typing in one field must not re-render the user list of every mapping row.
export const ConfigField = memo(function ConfigField({ field, draft, error, secretsWritable, users, disabled, onChange }: FieldProps) {
  const t = useTranslations();
  const setDraft = (next: Draft | undefined) => onChange(field.key, next);
  const id = `integration-${field.key}`;
  const describedBy = error ? `${id}-help ${id}-error` : `${id}-help`;
  const invalid = !!error;
  const wide = field.type === "bool" || field.type === "map" || field.type === "secret";
  const removing = field.type === "secret" && draft === null;
  const replacing = field.type === "secret" && typeof draft === "string";
  let help = t(field.helpKey);
  if (field.type === "secret") {
    if (field.readOnly) help = secretsWritable ? t("integrations.unsetEnv", { name: field.envVar! }) : t("integrations.envTokenUnaffected");
    else if (removing) help = t(secretsWritable ? "integrations.removeHelp" : "integrations.removeHelpNoKey");
    else if (!secretsWritable) help = t(field.source === "stored" ? "integrations.tokenRemoveOnly" : "integrations.tokenDisabled");
    else if (replacing) help = t("integrations.savedEncrypted");
  }

  let control: ReactNode;
  if (field.type === "bool") {
    const on = draft === true;
    control = (
      <div className="flex items-center gap-2.5">
        <Switch id={id} checked={on} disabled={disabled || field.readOnly} aria-invalid={invalid} aria-describedby={describedBy} onCheckedChange={setDraft} />
        <span className="text-xs text-muted-foreground">
          {field.readOnly ? t(on ? "integrations.onByEnv" : "integrations.offByEnv") : t(on ? "integrations.on" : "integrations.off")}
        </span>
      </div>
    );
  } else if (field.type === "map" && !field.readOnly) {
    control = <MapEditor field={field} rows={draft as MapRow[]} users={users} disabled={disabled} invalid={invalid} describedBy={describedBy} onChange={setDraft} />;
  } else if (field.readOnly) {
    const shown = field.type === "secret" || field.type === "map" ? t("integrations.setByEnv") : String(draft ?? "");
    control = (
      <div className="relative">
        <Lock className="absolute left-3 top-1/2 size-[13px] -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input id={id} readOnly value={shown} aria-invalid={invalid} aria-describedby={describedBy} className={cn(INPUT, LOCKED, "pl-8")} />
      </div>
    );
  } else if (field.type === "secret") {
    control = <SecretEditor field={field} id={id} draft={draft as string | null | undefined} writable={secretsWritable} disabled={disabled} invalid={invalid} describedBy={describedBy} onChange={setDraft} />;
  } else {
    const numeric = field.type !== "string";
    const placeholder = sibling(field, "placeholder");
    control = (
      <div className="relative">
        <Input id={id} value={draft as string} disabled={disabled} inputMode={field.type === "number" ? "numeric" : undefined} aria-invalid={invalid} aria-describedby={describedBy}
          placeholder={t.has(placeholder) ? t(placeholder) : asText(field, field.default)} className={cn(INPUT, numeric && "pr-20 font-mono")} onChange={event => setDraft(event.target.value)} />
        {numeric && <span aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11px] text-muted-foreground">{t(`integrations.units.${field.type}`)}</span>}
      </div>
    );
  }

  return (
    <div className={cn("min-w-0 space-y-1.5", wide && "md:col-span-2")} data-field={field.key}>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={field.type === "map" && !field.readOnly ? undefined : id} className="text-[13px]">
          {removing || replacing ? t(removing ? "integrations.removing" : "integrations.replacing", { label: t(field.labelKey) }) : t(field.labelKey)}
        </Label>
        <span aria-hidden="true" className="font-mono text-[11px] text-muted-foreground">{field.key}</span>
        {field.readOnly ? <EnvBadge name={field.envVar!} />
          : <Badge variant="outline" className="bg-secondary text-[11px] text-muted-foreground">{t(`integrations.source.${field.source}`)}</Badge>}
      </div>
      {control}
      <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p>
      {error && (
        <p id={`${id}-error`} className="flex items-center gap-1.5 text-xs font-medium text-destructive">
          <CircleAlert className="size-3 shrink-0" aria-hidden="true" />{error}
        </p>
      )}
    </div>
  );
});
