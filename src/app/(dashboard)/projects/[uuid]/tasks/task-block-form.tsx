"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format-date";
import { clientLogger } from "@/lib/logger-client";
import { TASK_BLOCK_LINK_MAX, TASK_BLOCK_REASON_MAX, type PullRequestRefusal, type TaskBlock, type TaskBlockActor } from "@/lib/task-block";
import type { Mentionable } from "@/services/mention.service";
import { BlockActorAvatar } from "./task-block-facts";

export interface TaskBlockInput {
  reason: string;
  waitingOn: { type: "user" | "agent"; uuid: string } | "unchanged" | null;
  until: string | null;
  /** The link to the pull request whose merge clears the block. */
  pullRequest: string | null;
}

/** The value of a datetime-local field: the reader's own time, to the minute. */
function toLocalField(iso: string | null | undefined): string {
  return iso ? formatDateTime(iso).replace(" ", "T") : "";
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1.5 flex items-start gap-1.5 text-xs text-destructive">
      <CircleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
      {children}
    </p>
  );
}

export function TaskBlockForm({ taskUuid, block, saving, refused, onPullRequestChange, onSave, onCancel }: {
  taskUuid: string;
  /** The block to change, or null to set a new one. */
  block: TaskBlock | null;
  saving: boolean;
  /** Why the server refused the pull request. A new object for each answer. */
  refused: { reason: PullRequestRefusal; host: string } | null;
  /** Another link was entered, so the refusal no longer applies. */
  onPullRequestChange: () => void;
  onSave: (input: TaskBlockInput) => void;
  onCancel: () => void;
}) {
  const t = useTranslations();
  const id = useId();
  const [loaded] = useState(() => ({ until: block?.until ?? null, field: toLocalField(block?.until) }));
  const [reason, setReason] = useState(block?.reason ?? "");
  const [waitingOn, setWaitingOn] = useState<TaskBlockActor | "unchanged" | null>(
    block?.waitingOnUnavailable ? "unchanged" : block?.waitingOn ?? null,
  );
  const [pullRequest, setPullRequest] = useState(block?.pullRequest?.url ?? "");
  const [endTime, setEndTime] = useState(loaded.field);
  const [reasonMissing, setReasonMissing] = useState(false);
  const [endTimeInvalid, setEndTimeInvalid] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const pullRequestRef = useRef<HTMLInputElement>(null);
  const endTimeRef = useRef<HTMLInputElement>(null);

  useEffect(() => { reasonRef.current?.focus(); }, []);
  useEffect(() => { if (refused) pullRequestRef.current?.focus(); }, [refused]);

  const submit = () => {
    const text = reason.trim();
    // An untouched field keeps the saved time, which can hold seconds the field can't show.
    const until = endTime === loaded.field ? loaded.until : endTime ? new Date(endTime).toISOString() : null;
    // A date without a time reads as an empty value, so ask the browser whether something was typed.
    const invalidUntil = endTimeRef.current?.validity.badInput || (until !== null && new Date(until).getTime() <= Date.now());
    setReasonMissing(!text);
    setEndTimeInvalid(!!invalidUntil);
    if (!text) reasonRef.current?.focus();
    else if (invalidUntil) endTimeRef.current?.focus();
    else onSave({
      reason: text,
      waitingOn: waitingOn && waitingOn !== "unchanged" ? { type: waitingOn.type, uuid: waitingOn.uuid } : waitingOn,
      until,
      pullRequest: pullRequest.trim() || null,
    });
  };

  const optional = <span className="text-xs font-normal text-muted-foreground">{t("common.optional")}</span>;
  return (
    <div className="mt-2 rounded-lg border border-border p-3">
      <Label htmlFor={`${id}-reason`} className="text-[13px] font-medium text-foreground">{t("tasks.block.reason")}</Label>
      <Textarea
        ref={reasonRef}
        id={`${id}-reason`}
        value={reason}
        maxLength={TASK_BLOCK_REASON_MAX}
        placeholder={t("tasks.block.reasonPlaceholder")}
        aria-required
        aria-invalid={reasonMissing}
        aria-describedby={reasonMissing ? `${id}-reason-error` : undefined}
        onChange={(event) => { setReason(event.target.value); setReasonMissing(false); }}
        className="mt-1.5 min-h-[72px] resize-none border-border md:text-[13px]"
      />
      {reasonMissing && <FieldError id={`${id}-reason-error`}>{t("tasks.block.reasonRequired")}</FieldError>}
      <p className="mt-1.5 text-right text-[11px] text-muted-foreground">{reason.length} / {TASK_BLOCK_REASON_MAX}</p>

      <Label id={`${id}-waiting`} className="mt-3 text-[13px] font-medium text-foreground">{t("tasks.block.waitingOn")}{optional}</Label>
      <WaitingOnField taskUuid={taskUuid} labelId={`${id}-waiting`} value={waitingOn} onChange={setWaitingOn} />
      <p className="mt-1.5 text-xs text-muted-foreground">{t("tasks.block.waitingOnHint")}</p>

      <Label htmlFor={`${id}-pr`} className="mt-4 text-[13px] font-medium text-foreground">{t("tasks.block.pullRequest")}{optional}</Label>
      <Input
        ref={pullRequestRef}
        id={`${id}-pr`}
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        maxLength={TASK_BLOCK_LINK_MAX}
        value={pullRequest}
        // The first read can take seconds, and its refusal is about this link.
        readOnly={saving}
        aria-invalid={!!refused}
        aria-describedby={`${refused ? `${id}-pr-error ` : ""}${id}-pr-hint`}
        onChange={(event) => { setPullRequest(event.target.value); onPullRequestChange(); }}
        className="mt-1.5 border-border max-sm:h-11 md:text-[13px]"
      />
      {refused && <FieldError id={`${id}-pr-error`}>{t(`tasks.block.${refused.reason}`, { host: refused.host })}</FieldError>}
      <p id={`${id}-pr-hint`} className="mt-1.5 text-xs text-muted-foreground">{t("tasks.block.pullRequestHint")}</p>

      <Label htmlFor={`${id}-end`} className="mt-4 text-[13px] font-medium text-foreground">{t("tasks.block.endTime")}{optional}</Label>
      <Input
        ref={endTimeRef}
        id={`${id}-end`}
        type="datetime-local"
        // Limits the year to four digits.
        max="9999-12-31T23:59"
        value={endTime}
        aria-invalid={endTimeInvalid}
        aria-describedby={`${endTimeInvalid ? `${id}-end-error ` : ""}${id}-end-hint`}
        onChange={(event) => { setEndTime(event.target.value); setEndTimeInvalid(false); }}
        className="mt-1.5 border-border dark:[color-scheme:dark] sm:w-60 md:text-[13px]"
      />
      {endTimeInvalid && <FieldError id={`${id}-end-error`}>{t("tasks.block.endTimePast")}</FieldError>}
      <p id={`${id}-end-hint`} className="mt-1.5 text-xs text-muted-foreground">{t("tasks.block.endTimeHint")}</p>

      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" size="sm" className="h-8 border-border text-xs text-foreground" disabled={saving} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" className="h-8 bg-primary text-xs text-white hover:bg-[#B56A42]" disabled={saving} onClick={submit}>
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t(block ? "common.save" : "tasks.block.mark")}
        </Button>
      </div>
    </div>
  );
}

function WaitingOnField({ taskUuid, labelId, value, onChange }: {
  taskUuid: string;
  labelId: string;
  value: TaskBlockActor | "unchanged" | null;
  onChange: (value: TaskBlockActor | null) => void;
}) {
  const t = useTranslations();
  const [query, setQuery] = useState("");
  // Stays open after a blur: closing on it moves the buttons below away from the click that caused the blur.
  const [open, setOpen] = useState(false);
  // The answer names its search, so an older answer never shows under newer text.
  const [answer, setAnswer] = useState<{ search: string; found: Mentionable[] | null } | null>(null);
  const chosenRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const moveFocus = useRef(false);
  const search = query.trim();

  // Choosing or removing someone replaces the focused control, so focus follows.
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (value ? chosenRef : inputRef).current?.focus();
  }, [value]);

  useEffect(() => {
    if (!search) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: search, limit: "20", entityType: "task", entityUuid: taskUuid });
        const response = await fetch(`/api/mentionables?${params}`, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok || !body.success) throw new Error(`Search answered ${response.status}`);
        if (!controller.signal.aborted) setAnswer({ search, found: body.data });
      } catch (error) {
        if (controller.signal.aborted) return;
        clientLogger.error("Failed to search people and agents:", error);
        setAnswer({ search, found: null });
      }
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, taskUuid]);

  const choose = (next: TaskBlockActor | null) => {
    moveFocus.current = true;
    setQuery("");
    setAnswer(null);
    onChange(next);
  };

  if (value) {
    const name = value === "unchanged" ? t("tasks.block.waitingOnUnavailable") : value.name;
    return (
      <div ref={chosenRef} tabIndex={-1} role="group" aria-labelledby={labelId} className="mt-1.5 flex h-9 items-center gap-2 rounded-md border border-border pl-3 pr-1 outline-none dark:bg-input/30">
        {value !== "unchanged" && <BlockActorAvatar actor={value} size={18} />}
        <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{name}</span>
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={t("tasks.block.remove", { name })} onClick={() => choose(null)}>
          <X className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </div>
    );
  }

  const found = answer?.search === search ? answer.found : undefined;
  const note = "px-3 py-4 text-center text-xs text-muted-foreground";
  const group = (type: "user" | "agent", heading: string) => {
    const candidates = found?.filter((candidate) => candidate.type === type) ?? [];
    return candidates.length > 0 && (
      <CommandGroup heading={heading}>
        {candidates.map((candidate) => (
          <CommandItem
            key={candidate.uuid}
            value={`${type}:${candidate.uuid}`}
            onSelect={() => choose(candidate)}
          >
            <BlockActorAvatar actor={candidate} size={24} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[13px]">{candidate.name}</span>
              {candidate.email && candidate.email !== candidate.name && (
                <span className="truncate text-[11px] text-muted-foreground">{candidate.email}</span>
              )}
            </span>
          </CommandItem>
        ))}
      </CommandGroup>
    );
  };

  return (
    <Command
      label={t("tasks.block.waitingOn")}
      shouldFilter={false}
      className={`mt-1.5 h-auto border border-border bg-transparent dark:bg-input/30 ${open ? "" : "[&_[data-slot=command-input-wrapper]]:border-b-0"}`}
    >
      <CommandInput
        ref={inputRef}
        value={query}
        onValueChange={setQuery}
        onFocus={() => setOpen(true)}
        placeholder={t("projectAccess.add.searchPlaceholder")}
        className="md:text-[13px]"
      />
      {open && (
        <CommandList>
          {!search ? (
            <p className={note}>{t("tasks.block.typeToSearch")}</p>
          ) : found === undefined ? (
            <p className={`${note} flex items-center justify-center gap-2`}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t("projectAccess.add.searching")}
            </p>
          ) : found === null ? (
            <p role="alert" className="px-3 py-4 text-center text-xs text-destructive">{t("common.genericError")}</p>
          ) : (
            <>
              <CommandEmpty className={note}>{t("tasks.block.noMatch")}</CommandEmpty>
              {group("user", t("tasks.block.people"))}
              {group("agent", t("tasks.block.agents"))}
            </>
          )}
        </CommandList>
      )}
    </Command>
  );
}
