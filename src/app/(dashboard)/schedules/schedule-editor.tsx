"use client";

import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import {
  AcceptanceCriteriaEditor,
  type AcceptanceCriteriaItemDraft,
} from "@/components/acceptance-criteria-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ScrollableDialog,
  ScrollableDialogDescription,
  ScrollableDialogTitle,
} from "@/components/ui/scrollable-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { hasNonEmptyAcceptanceCriteria } from "@/lib/acceptance-criteria";
import { isValidCron, isValidTimezone, MAX_CRON_LENGTH } from "@/lib/cron";
import { cronError, parseCronModel, serializeCronModel, type CronModel } from "@/lib/cron-model";
import type { CreateScheduleInput, ScheduleTemplate } from "@/services/schedule.service";
import { cronSummary } from "./cron-summary";
import { DEFAULT_BUILDER_CRON, ScheduleBuilder } from "./schedule-builder";
import { ScheduleCalendar } from "./schedule-calendar";
import type { ResolvedAtTime } from "@/lib/at-time";
import type { CreateAtJobInput } from "@/services/at-job.service";
import type { AtJobDto, ScheduleDto, ScheduleProject } from "./schedule-types";
import { scheduleRequest, ScheduleRequestError } from "./use-schedules";

type Assignee = { uuid: string; name: string };
type RequestResult<T> =
  | { key: string; data: T }
  | { key: string; error: unknown };

type AtPreview = Omit<ResolvedAtTime, "instant"> & { instant: string };

type EditorProps = {
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  projects: ScheduleProject[];
} & (
  | { schedule: ScheduleDto | null; onSave: (input: CreateScheduleInput) => Promise<void>; atJob?: never }
  | { schedule: null; onSave?: never; atJob: { job: AtJobDto | null; save: (input: CreateAtJobInput) => Promise<void> } }
);

function builderModel(cron: string): CronModel | null {
  const parsed = parseCronModel(cron);
  return parsed.ok && parsed.representable ? parsed.model : null;
}

/** Canonical builder text for a cron, or null when the builder cannot show it. */
function canonicalCron(cron: string): string | null {
  const model = builderModel(cron);
  return model ? serializeCronModel(model) : null;
}

export function ScheduleEditor({ open, ...props }: EditorProps & { open: boolean }) {
  return open ? <EditorForm key={props.schedule?.uuid ?? "create"} {...props} /> : null;
}

function EditorForm({ onOpenChange, onCloseAutoFocus, schedule: recurring, projects, onSave, atJob }: EditorProps) {
  const schedule = atJob ? atJob.job : recurring;
  const at = useTranslations("schedules.at");
  const [when, setWhen] = useState(atJob?.job?.runAt ?? "");
  const oneTime = Boolean(atJob);
  const t = useTranslations("schedules.editor");
  const tCommon = useTranslations("common");
  const tPriority = useTranslations("priority");
  const format = useFormatter();
  const locale = useLocale();
  const formId = useId();
  const editableProjects = projects.filter((project) => project.canEdit);
  const [projectUuid, setProjectUuid] = useState(schedule?.projectUuid ?? "");
  const [assigneeUuid, setAssigneeUuid] = useState(schedule?.assigneeUuid ?? "");
  const [name, setName] = useState(schedule?.name ?? "");
  const initialCron = recurring?.cron ?? DEFAULT_BUILDER_CRON;
  const [cron, setCron] = useState(initialCron);
  // Builder picks the cron text cannot round-trip (step 1, never-run dates) live in their own state.
  const [builderState, setBuilderState] = useState(() => builderModel(initialCron));
  // Builder first; a stored cron the pickers cannot show opens as cron text.
  const [advanced, setAdvanced] = useState(builderState === null);
  const [timezone, setTimezone] = useState(schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC");
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [isDeploy, setIsDeploy] = useState(recurring?.isDeploy ?? false);
  const [title, setTitle] = useState(schedule?.template.title ?? "");
  const [description, setDescription] = useState(schedule?.template.description ?? "");
  const [priority, setPriority] = useState<NonNullable<ScheduleTemplate["priority"]>>(schedule?.template.priority ?? "medium");
  const [storyPoints, setStoryPoints] = useState(String(schedule?.template.storyPoints ?? ""));
  const [criteria, setCriteria] = useState<AcceptanceCriteriaItemDraft[]>(
    schedule?.template.acceptanceCriteriaItems.map((item) => ({
      description: item.description,
      required: item.required ?? true,
    })) ?? [{ description: "", required: true }],
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ cause: unknown } | null>(null);
  const [assigneeResult, setAssigneeResult] = useState<RequestResult<Assignee[]> | null>(null);
  const [previewResult, setPreviewResult] = useState<RequestResult<string[] | AtPreview> | null>(null);
  const previewCron = cron.trim();
  const previewTimezone = timezone.trim();
  const { model, cronIssue } = useMemo(() => ({
    model: builderModel(previewCron),
    cronIssue: previewCron ? cronError(previewCron) : null,
  }), [previewCron]);
  const neverRuns = cronIssue !== null && previewCron.length <= MAX_CRON_LENGTH && isValidCron(previewCron);
  const timezoneValid = !previewTimezone || isValidTimezone(previewTimezone);
  const cadenceValid = Boolean(previewCron && previewTimezone && cronIssue === null && timezoneValid);
  const summary = useMemo(
    () => (previewCron && cronIssue === null ? cronSummary(previewCron, locale) ?? t("customSummary") : null),
    [previewCron, cronIssue, locale, t],
  );
  const timeText = when.trim();
  const previewKey = JSON.stringify(oneTime
    ? { [/^\d{4}-\d{2}-\d{2}[T ]/.test(timeText) ? "local" : "when"]: timeText, timezone: previewTimezone }
    : { cron: previewCron, timezone: previewTimezone });
  const valid = oneTime ? Boolean(timeText && previewTimezone && timezoneValid) : cadenceValid;
  // Returning to the same relative phrase must wait for a fresh server resolution.
  if (oneTime && previewResult && previewResult.key !== previewKey) setPreviewResult(null);
  const preview = previewResult?.key === previewKey ? previewResult : null;
  const previewRejected = Boolean(preview && "error" in preview &&
    preview.error instanceof ScheduleRequestError && preview.error.reason);
  const options = assigneeResult?.key === projectUuid ? assigneeResult : null;
  const assignees = options && "data" in options ? options.data : [];
  const eligibleAssignee = assignees.some((agent) => agent.uuid === assigneeUuid);
  const resolved = preview && "data" in preview && !Array.isArray(preview.data) ? preview.data : null;
  const [expired, setExpired] = useState<AtPreview | null>(null);
  useEffect(() => {
    if (!resolved) return;
    const remaining = Date.parse(resolved.instant) - Date.now();
    if (remaining > 2_147_483_647) return;
    const timer = window.setTimeout(() => setExpired(resolved), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [resolved]);
  const canSave = (!oneTime || (resolved && expired !== resolved)) && !saving && projectUuid && eligibleAssignee && name.trim() && valid && title.trim() && hasNonEmptyAcceptanceCriteria(criteria) && preview && "data" in preview;

  useEffect(() => {
    if (!projectUuid) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ projectUuid });
    void scheduleRequest<{ assignees: Assignee[] }>(`/options?${query}`, { signal: controller.signal })
      .then(({ assignees }) => {
        if (!controller.signal.aborted) setAssigneeResult({ key: projectUuid, data: assignees });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setAssigneeResult({ key: projectUuid, error });
        }
      });
    return () => controller.abort();
  }, [projectUuid]);

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void scheduleRequest<string[] | AtPreview>("/preview", {
        method: "POST",
        body: previewKey,
        signal: controller.signal,
      }, oneTime ? "at-jobs" : "schedules").then((data) => {
        if (!controller.signal.aborted) setPreviewResult({ key: previewKey, data });
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setPreviewResult({ key: previewKey, error });
        }
      });
    }, 300);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [valid, oneTime, previewKey]);

  function updateFromBuilder(next: CronModel) {
    setBuilderState(next);
    const text = serializeCronModel(next);
    // Picking back the stored schedule keeps its original text, so an unedited cron is never rewritten.
    setCron(text === canonicalCron(initialCron) ? initialCron : text);
  }

  function errorMessage(error: unknown, fallback: "saveError" | "previewError") {
    if (error instanceof ScheduleRequestError && error.reason) {
      const key = "validation." + error.reason;
      if (t.has(key)) return t(key);
    }
    return t(fallback);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) return;
    if (resolved && Date.parse(resolved.instant) <= Date.now()) {
      setExpired(resolved);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const input = {
        projectUuid,
        assigneeUuid,
        name: name.trim(),
        timezone: previewTimezone,
        enabled,
        template: {
          title: title.trim(),
          description: description || null,
          priority,
          storyPoints: storyPoints === "" ? null : Number(storyPoints),
          acceptanceCriteriaItems: criteria.filter((item) => item.description.trim()),
        },
      };
      if (atJob) {
        if (!resolved) return;
        // Freeze the preview so a relative phrase cannot drift while the template is edited.
        await atJob.save({ ...input, local: resolved.instant });
      } else {
        await onSave({ ...input, cron: previewCron, isDeploy });
      }
      onOpenChange(false);
    } catch (error) {
      setSaveError({ cause: error });
    } finally {
      setSaving(false);
    }
  }

  return (
    <ScrollableDialog
      open
      onOpenChange={(open) => { if (!saving) onOpenChange(open); }}
      className="sm:max-w-2xl"
      showCloseButton={false}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <>
          <ScrollableDialogTitle>{atJob ? at(schedule ? "edit" : "create") : t(schedule ? "editTitle" : "createTitle")}</ScrollableDialogTitle>
          <ScrollableDialogDescription>{atJob ? at("description") : t("description")}</ScrollableDialogDescription>
        </>
      }
      footer={
        <>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" form={formId} disabled={!canSave}>
            {saving ? tCommon("saving") : tCommon(schedule ? "save" : "create")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-5">
        {saveError && (
          <p className="text-sm text-destructive" role="alert">
            {errorMessage(saveError.cause, "saveError")}
          </p>
        )}
        <fieldset disabled={saving} className="space-y-4">
          <div className="grid gap-2">
            <Label htmlFor={`${formId}-name`}>{t("name")}</Label>
            <Input id={`${formId}-name`} value={name} onChange={(event) => setName(event.target.value)} required />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <Label htmlFor={`${formId}-project`}>{t("project")}</Label>
              {schedule ? (
                <Input
                  id={`${formId}-project`}
                  readOnly
                  value={projects.find((project) => project.uuid === projectUuid)?.name ?? projectUuid}
                />
              ) : (
                <Select
                  value={projectUuid}
                  onValueChange={(value) => {
                    setProjectUuid(value);
                    setAssigneeUuid("");
                    setAssigneeResult(null);
                  }}
                  disabled={saving || !editableProjects.length}
                >
                  <SelectTrigger id={`${formId}-project`} className="w-full">
                    <SelectValue placeholder={t(editableProjects.length ? "chooseProject" : "noProjects")} />
                  </SelectTrigger>
                  <SelectContent className="z-[120]">
                    {editableProjects.map((project) => (
                      <SelectItem key={project.uuid} value={project.uuid}>{project.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="min-w-0 space-y-2">
              <Label htmlFor={`${formId}-assignee`}>{t("assignee")}</Label>
              <Select
                value={eligibleAssignee ? assigneeUuid : ""}
                onValueChange={(value) => { if (value) setAssigneeUuid(value); }}
                disabled={saving || !assignees.length}
              >
                <SelectTrigger id={`${formId}-assignee`} className="w-full">
                  <SelectValue placeholder={t("chooseAssignee")} />
                </SelectTrigger>
                <SelectContent className="z-[120]">
                  {assignees.map((assignee) => (
                    <SelectItem key={assignee.uuid} value={assignee.uuid}>{assignee.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {projectUuid && (
                <div aria-live="polite" className="text-xs text-muted-foreground">
                  {!options && t("assigneesLoading")}
                  {options && "error" in options && (
                    <span className="text-destructive">{t("assigneesError")}</span>
                  )}
                  {options && "data" in options && !options.data.length && t("noAssignees")}
                </div>
              )}
            </div>
          </div>

          {oneTime ? (
            <div className="grid gap-2">
              <Label htmlFor={`${formId}-when`}>{at("when")}</Label>
              <Input id={`${formId}-when`} value={when} required maxLength={200}
                onChange={(event) => setWhen(event.target.value)} aria-describedby={`${formId}-hint`} />
              <p className="text-sm text-muted-foreground" id={`${formId}-hint`}>{at("hint")}</p>
            </div>
          ) : (
          <fieldset className="space-y-3" aria-labelledby={`${formId}-when`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span id={`${formId}-when`} className="text-sm font-medium">{t("when")}</span>
              <div className="flex items-center gap-2">
                <Switch
                  id={`${formId}-advanced`}
                  checked={advanced}
                  disabled={advanced && !model}
                  aria-describedby={advanced && !model ? `${formId}-advanced-hint` : undefined}
                  onCheckedChange={(checked) => {
                    if (!checked && model) setBuilderState(model);
                    setAdvanced(checked);
                  }}
                />
                <Label htmlFor={`${formId}-advanced`}>{t("advanced")}</Label>
              </div>
            </div>
            {advanced ? (
              <div className="grid gap-2">
                <Label htmlFor={`${formId}-cron`}>{t("cron")}</Label>
                <Input
                  id={`${formId}-cron`}
                  className="font-mono"
                  value={cron}
                  placeholder={t("cronExample")}
                  onChange={(event) => setCron(event.target.value)}
                  aria-invalid={cronIssue !== null}
                  aria-describedby={cronIssue !== null ? `${formId}-cron-error` : undefined}
                  required
                />
                {!model && (
                  <p id={`${formId}-advanced-hint`} className="text-xs text-muted-foreground">
                    {t(cronIssue === null && previewCron ? "notRepresentable" : "builderNeedsValidCron")}
                  </p>
                )}
              </div>
            ) : builderState && (
              <ScheduleBuilder idPrefix={`${formId}-builder`} model={builderState} onChange={updateFromBuilder} />
            )}
            {cronIssue !== null && (
              <p id={`${formId}-cron-error`} role="alert" className="text-sm text-destructive">
                {locale === "en" ? cronIssue : t(neverRuns ? "validation.noFutureRuns" : "validation.cron")}
              </p>
            )}
          </fieldset>
          )}
          <div className="grid gap-2 sm:max-w-xs">
            <Label htmlFor={`${formId}-timezone`}>{t("timezone")}</Label>
            <Input
              id={`${formId}-timezone`}
              value={timezone}
              placeholder={t("timezoneExample")}
              onChange={(event) => setTimezone(event.target.value)}
              aria-invalid={!timezoneValid}
              aria-describedby={!timezoneValid ? `${formId}-timezone-error` : undefined}
              required
            />
            {!timezoneValid && (
              <p id={`${formId}-timezone-error`} role="alert" className="text-sm text-destructive">
                {t("validation.timezone")}
              </p>
            )}
          </div>
          <div className="space-y-1.5 rounded-md border bg-muted/40 p-3" aria-live="polite" aria-atomic="true">
            {oneTime ? <>
              <p className="text-sm font-medium">{at("resolved")}</p>
              {valid && !preview && <p>{t("previewLoading")}</p>}
              {valid && preview && "error" in preview && (
                <p role="alert" className="text-destructive">{preview.error instanceof ScheduleRequestError
                  ? preview.error.reason === "past" ? at("past") : preview.error.reason === "when" ? at("invalid") : t("previewError")
                  : t("previewError")}</p>
              )}
              {resolved && <>
                <time dateTime={resolved.instant}>{resolved.wallClock.replace("T", " ")} · {resolved.timezone}</time>
                {resolved.adjustment !== "none" && <p>{at(resolved.adjustment)}</p>}
                {expired === resolved && <p role="alert" className="text-destructive">{at("past")}</p>}
              </>}
            </> : <>
            {summary && (
              <div className="space-y-0.5">
                <p className="text-sm font-medium">{summary}</p>
                <p className="text-xs text-muted-foreground"><code>{previewCron}</code> · {previewTimezone}</p>
              </div>
            )}
            <p id={`${formId}-next-runs`} className="text-sm font-medium">{t("nextRuns")}</p>
            {!cadenceValid && <p className="text-sm text-muted-foreground">{t("previewPrompt")}</p>}
            {cadenceValid && !preview && (
              <p className="text-sm text-muted-foreground">{t("previewLoading")}</p>
            )}
            {cadenceValid && preview && "error" in preview && (
              <p className="text-sm text-destructive">
                {errorMessage(preview.error, "previewError")}
              </p>
            )}
            {cadenceValid && preview && "data" in preview && Array.isArray(preview.data) && (
              <ol aria-labelledby={`${formId}-next-runs`} className="space-y-1 text-sm tabular-nums text-muted-foreground">
                {preview.data.map((run) => (
                  <li key={run}>
                    <time dateTime={run}>
                      {format.dateTime(new Date(run), {
                        dateStyle: "medium",
                        timeStyle: "short",
                        timeZone: previewTimezone,
                      })}
                    </time>
                  </li>
                ))}
              </ol>
            )}
            </>}
          </div>
          {/* Stays mounted while the preview reloads or fails transiently, so the paged month survives edits. */}
          {!oneTime && !previewRejected && (
            <ScheduleCalendar cron={cronIssue === null ? previewCron : ""} timezone={previewTimezone} />
          )}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <div className="flex items-center gap-2">
              <Switch id={`${formId}-enabled`} checked={enabled} onCheckedChange={setEnabled} />
              <Label htmlFor={`${formId}-enabled`}>{t("enabled")}</Label>
            </div>
            {!oneTime && <div className="flex items-center gap-2">
              <Switch id={`${formId}-deployment`} checked={isDeploy} onCheckedChange={setIsDeploy} />
              <Label htmlFor={`${formId}-deployment`}>{tCommon("deployment")}</Label>
            </div>}
          </div>
        </fieldset>

        <fieldset disabled={saving} className="space-y-4 border-t pt-4">
          <legend className="pr-2 text-sm font-semibold">{t("template")}</legend>
          <div className="grid gap-2">
            <Label htmlFor={`${formId}-title`}>{t("title")}</Label>
            <Input
              id={`${formId}-title`}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              aria-describedby={`${formId}-placeholders`}
              required
            />
            <p id={`${formId}-placeholders`} className="text-xs text-muted-foreground">
              {t("placeholders", { date: "{{date}}", time: "{{time}}", datetime: "{{datetime}}" })}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${formId}-description`}>{t("taskDescription")}</Label>
            <Textarea id={`${formId}-description`} value={description} onChange={(event) => setDescription(event.target.value)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={`${formId}-priority`}>{t("priority")}</Label>
              <Select
                value={priority}
                onValueChange={(value: typeof priority) => setPriority(value)}
                disabled={saving}
              >
                <SelectTrigger id={`${formId}-priority`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[120]">
                  {(["low", "medium", "high"] as const).map((option) => (
                    <SelectItem key={option} value={option}>{tPriority(option)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${formId}-story-points`}>{t("storyPoints")}</Label>
              <Input
                id={`${formId}-story-points`}
                type="number"
                min={0}
                max={1000}
                step="any"
                value={storyPoints}
                onChange={(event) => setStoryPoints(event.target.value)}
              />
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="pb-2 text-sm font-medium">{t("criteria")}</legend>
            <AcceptanceCriteriaEditor items={criteria} onChange={setCriteria} disabled={saving} />
          </fieldset>
        </fieldset>
      </form>
    </ScrollableDialog>
  );
}
