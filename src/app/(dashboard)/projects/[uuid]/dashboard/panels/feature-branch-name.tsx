"use client";

// "Branch name" inside the "Feature branch" card: the name, who gave it, and the form to change it.

import { useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "next-intl";
import { CircleAlert, Lock, Pencil } from "lucide-react";
import { CopyBranchButton } from "@/components/branches/copy-branch-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ideaBranchNameProblem } from "@/services/idea-branches/branch-name";
import type { FeatureBranchName as BranchName } from "@/services/idea-branches/feature-branch-name";

interface FeatureBranchNameProps {
  branch: BranchName;
  /** Work on the idea has started. A fixed name without it was fixed by a recorded branch. */
  workStarted: boolean;
  canEdit: boolean;
  /** Saves a name, or null for the suggestion. False when it was not saved. */
  onSave: (name: string | null) => Promise<boolean>;
}

const ID = "feature-branch-name";

export function FeatureBranchName({ branch, workStarted, canEdit, onSave }: FeatureBranchNameProps) {
  const t = useTranslations("ideaTracker.featureBranch.name");
  const tc = useTranslations("common");
  const { name, source, fixed } = branch;
  const editable = canEdit && !fixed;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<"characters" | "invalid" | "reserved" | "notSaved" | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  // A name that gets fixed meanwhile ends the edit.
  const editing = editable && draft !== null;

  const show = (next: string | null) => {
    flushSync(() => {
      setDraft(next);
      setError(null);
    });
    (next === null ? editRef : inputRef).current?.focus();
  };
  const fail = (reason: typeof error) => {
    setError(reason);
    inputRef.current?.focus();
  };
  const save = async (next: string | null) => {
    if (saving) return;
    setSaving(true);
    const saved = await onSave(next);
    setSaving(false);
    if (saved) show(null);
    else fail("notSaved");
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next = draft!.trim();
    if (!next) return;
    // Saving an unchanged name makes it the person's own.
    if (next === name && source === "person") return show(null);
    const problem = next === name && source !== "suggested" ? null : ideaBranchNameProblem(next);
    if (problem) fail(problem);
    else void save(next);
  };

  return (
    <div className="border-t border-border pt-2.5">
      {editing ? (
        <form onSubmit={submit} noValidate>
          <label htmlFor={ID} className="mb-1 block text-[11px] font-medium leading-[18px] text-muted-foreground">{t("label")}</label>
          <Input
            ref={inputRef}
            id={ID}
            value={draft}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={error !== null}
            aria-describedby={error ? `${ID}-error` : undefined}
            className="bg-card font-mono shadow-none dark:bg-card md:text-xs"
            onChange={(event) => { setDraft(event.target.value); setError(null); }}
          />
          {error && (
            <p id={`${ID}-error`} role="alert" className="mt-2 flex items-start gap-1.5 text-xs leading-[18px] text-destructive dark:text-[#F28B8B]">
              <CircleAlert aria-hidden="true" className="mt-[3px] size-3 shrink-0" />{t(`errors.${error}`)}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <Button type="submit" size="sm" className="h-8 px-3 text-xs" disabled={saving || !draft.trim()}>{tc(saving ? "saving" : "save")}</Button>
            <Button type="button" size="sm" variant="outline" className="h-8 bg-card px-3 text-xs shadow-none dark:bg-card" disabled={saving} onClick={() => show(null)}>{tc("cancel")}</Button>
            <Button type="button" size="sm" variant="link" className="h-8 px-1 text-xs" disabled={saving} onClick={() => void save(null)}>{t("useSuggestion")}</Button>
          </div>
        </form>
      ) : (
        <>
          <p className="mb-1 text-[11px] font-medium leading-[18px] text-muted-foreground">{t("label")}</p>
          <div className="flex items-center gap-1">
            <p className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md border border-border bg-card px-2.5 py-[5px]">
              {fixed && <Lock aria-hidden="true" className="mt-[3px] size-3 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 font-mono text-xs leading-[18px] text-foreground wrap-anywhere">{name}</span>
            </p>
            <CopyBranchButton branch={name} />
            {editable && (
              <Button ref={editRef} type="button" variant="ghost" size="icon" className="size-6 text-muted-foreground" aria-label={t("edit")} onClick={() => show(name)}>
                <Pencil className="size-3.5" />
              </Button>
            )}
          </div>
          <p className="mt-1.5 text-[11px] leading-[18px] text-muted-foreground">
            {t(fixed ? (workStarted ? "fixed" : "fixedByRecord") : source === "suggested" ? "suggested" : editable ? `setBy.${source}` : `setByReadOnly.${source}`)}
          </p>
        </>
      )}
    </div>
  );
}
