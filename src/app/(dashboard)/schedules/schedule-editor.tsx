"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { CircleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { hasNonEmptyAcceptanceCriteria } from "@/lib/acceptance-criteria";
import { isValidCron, isValidTimezone, MAX_CRON_LENGTH } from "@/lib/cron";
import { cronError, parseCronModel, sameRunTimes, serializeCronModel, type CronModel } from "@/lib/cron-model";
import { isValidTaskStoryPoints, TASK_STORY_POINTS_MAX, TASK_STORY_POINTS_MIN } from "@/lib/task-story-points";
import { cn } from "@/lib/utils";
import type { CreateScheduleInput, ScheduleTemplate } from "@/services/schedule.service";
import { detectPreset, type SchedulePreset } from "@/lib/cron-presets";
import { cronSummary } from "./cron-summary";
import { DEFAULT_BUILDER_CRON, PresetScheduleBuilder } from "./schedule-builder";
import { ScheduleCalendar } from "./schedule-calendar";
import { NextRuns, ScheduleSummary, type ScheduleProblem } from "./schedule-preview";
import { useSchedulePreview } from "./use-schedule-preview";
import type { ResolvedAtTime } from "@/lib/at-time";
import type { CreateAtJobInput } from "@/services/at-job.service";
import type { AtJobDto, ScheduleDto, ScheduleProject } from "./schedule-types";
import { scheduleRequest, ScheduleRequestError } from "./use-schedules";

type Assignee = { uuid: string; name: string };
type RequestResult<T> =
  | { key: string; data: T }
  | { key: string; error: unknown };

const EDITOR_TABS = ["overview", "calendar", "cron"] as const;
type EditorTab = (typeof EDITOR_TABS)[number];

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

export function initialBuilderView(cron: string) {
  const model = builderModel(cron);
  if (!model) return { mode: "text" } as const;
  const preset = detectPreset(model);
  return preset === "custom"
    ? { mode: "custom", model } as const
    : { mode: "preset", preset, model } as const;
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
  const locale = useLocale();
  const formId = useId();
  const editableProjects = projects.filter((project) => project.canEdit);
  const [projectUuid, setProjectUuid] = useState(schedule?.projectUuid ?? "");
  const [assigneeUuid, setAssigneeUuid] = useState(schedule?.assigneeUuid ?? "");
  const [name, setName] = useState(schedule?.name ?? "");
  const storedCron = recurring?.cron;
  const initialCron = storedCron ?? DEFAULT_BUILDER_CRON;
  const [cron, setCron] = useState(initialCron);
  // Not derived from the text: step 1 and dates that never run would lose the picks.
  const [view, setView] = useState(() => initialBuilderView(initialCron));
  const [tab, setTab] = useState<EditorTab>("overview");
  const scrollRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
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
  const [previewResult, setPreviewResult] = useState<RequestResult<AtPreview> | null>(null);
  const previewCron = cron.trim();
  const previewTimezone = timezone.trim();
  const cronIssue = useMemo(() => cronError(previewCron), [previewCron]);
  const neverRuns = cronIssue !== null && previewCron.length <= MAX_CRON_LENGTH && isValidCron(previewCron);
  const timezoneValid = isValidTimezone(previewTimezone);
  const cadenceValid = cronIssue === null && timezoneValid;
  const summary = useMemo(
    () => (cronIssue === null ? cronSummary(previewCron, locale) ?? t("customSummary") : null),
    [previewCron, cronIssue, locale, t],
  );
  const timeText = when.trim();
  const cronPreview = useSchedulePreview(previewCron, previewTimezone, !oneTime && cadenceValid);
  const previewKey = JSON.stringify(
    { [/^\d{4}-\d{2}-\d{2}[T ]/.test(timeText) ? "local" : "when"]: timeText, timezone: previewTimezone }
  );
  const valid = oneTime ? Boolean(timeText && timezoneValid) : cadenceValid;
  // Returning to the same relative phrase must wait for a fresh server resolution.
  if (oneTime && previewResult && previewResult.key !== previewKey) setPreviewResult(null);
  const preview = previewResult?.key === previewKey ? previewResult : null;
  const options = assigneeResult?.key === projectUuid ? assigneeResult : null;
  const assignees = options && "data" in options ? options.data : [];
  const eligibleAssignee = assignees.some((agent) => agent.uuid === assigneeUuid);
  const resolved = preview && "data" in preview ? preview.data : null;
  const [expired, setExpired] = useState<AtPreview | null>(null);
  useEffect(() => {
    if (!resolved) return;
    const remaining = Date.parse(resolved.instant) - Date.now();
    if (remaining > 2_147_483_647) return;
    const timer = window.setTimeout(() => setExpired(resolved), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [resolved]);
  const previewReady = oneTime ? resolved && expired !== resolved : cronPreview.status === "ready";
  const missingField = !name.trim() || !projectUuid || !title.trim() || !hasNonEmptyAcceptanceCriteria(criteria);
  const canSave = previewReady && !saving && valid && eligibleAssignee && !missingField;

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
    if (!oneTime || !valid) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void scheduleRequest<AtPreview>("/preview", {
        method: "POST",
        body: previewKey,
        signal: controller.signal,
      }, "at-jobs").then((data) => {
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

  function changeTab(next: EditorTab) {
    setTab(next);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  /** A browser silently refuses to submit when the invalid field is hidden, so open its tab first. */
  function revealInvalidField(event: FormEvent<HTMLFormElement>) {
    const field = event.target as HTMLElement;
    const owner = field.closest<HTMLElement>("[data-editor-tab]")?.dataset.editorTab as EditorTab | undefined;
    const first = [...event.currentTarget.elements].find((item) => item instanceof HTMLInputElement && !item.validity.valid);
    // Each invalid field fires its own event; only the first is revealed.
    if (!owner || field !== first) return;
    if (owner !== tab) flushSync(() => changeTab(owner));
    field.focus();
  }

  function updateFromText(text: string) {
    setCron(text);
    const parsed = parseCronModel(text.trim());
    // While the text is not valid, the pickers keep their last choice.
    if (!parsed.ok) return;
    if (parsed.representable && view.mode !== "text" && sameRunTimes(view.model, parsed.model)) return;
    setView(initialBuilderView(text));
  }

  function updateFromBuilder({ preset, model }: { preset: SchedulePreset; model: CronModel }) {
    setView(preset === "custom" ? { mode: "custom", model } : { mode: "preset", preset, model });
    const text = serializeCronModel(model);
    // Changing the builder type alone must keep the typed spelling.
    if (view.mode !== "text" && text === serializeCronModel(view.model)) return;
    // Picking back the stored schedule keeps its original text, so an unedited cron is never rewritten.
    setCron(storedCron !== undefined && text === canonicalCron(storedCron) ? storedCron : text);
  }

  function errorMessage(error: unknown, fallback: "saveError" | "previewError") {
    if (error instanceof ScheduleRequestError && error.reason) {
      if (oneTime && error.reason === "past") return at("past");
      if (oneTime && error.reason === "when") return at("invalid");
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

  const refusal = cronPreview.rejected ? errorMessage(cronPreview.error, "previewError") : null;
  const zoneRefused = cronPreview.rejected && (cronPreview.error as ScheduleRequestError).reason === "timezone";
  const cronIssueText = locale === "en" ? cronIssue : t(neverRuns ? "validation.noFutureRuns" : "validation.cron");
  const cronMessage = cronIssue !== null ? cronIssueText : zoneRefused ? null : refusal;
  // One-time jobs show no message for an empty time zone.
  const showZoneIssue = !timezoneValid && (!oneTime || previewTimezone !== "");
  const timezoneError = showZoneIssue ? t("validation.timezone") : zoneRefused ? refusal : null;
  const problem: ScheduleProblem | null =
    cronIssue !== null ? "cron" : !timezoneValid ? "timezone" : cronPreview.rejected ? "refused" : null;
  // The builder's own text can fail too (February 30), and then the pickers are the way out.
  const builderUsable = cronIssue === null || (view.mode !== "text" && serializeCronModel(view.model) === previewCron);
  const needsAttention: Record<EditorTab, boolean> = {
    overview: missingField || Boolean(options && !eligibleAssignee) || !isValidTaskStoryPoints(Number(storyPoints)),
    calendar: cronPreview.status === "error" && !cronPreview.rejected,
    cron: problem !== null,
  };

  const identityFields = (
    <>
      <div className="grid gap-2">
        <Label htmlFor={`${formId}-name`}>{t("name")}</Label>
        <Input id={`${formId}-name`} ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} required />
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
    </>
  );

  const timezoneField = (
    <div className="grid gap-2 sm:max-w-xs">
      <Label htmlFor={`${formId}-timezone`}>{t("timezone")}</Label>
      <Input
        id={`${formId}-timezone`}
        value={timezone}
        placeholder={t("timezoneExample")}
        onChange={(event) => setTimezone(event.target.value)}
        aria-invalid={timezoneError !== null}
        aria-describedby={timezoneError !== null ? `${formId}-timezone-error` : undefined}
        required
      />
      {timezoneError !== null && (
        <p id={`${formId}-timezone-error`} role="alert" className="text-sm text-destructive">
          {timezoneError}
        </p>
      )}
    </div>
  );

  const switches = (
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
  );

  const templateFields = (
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
            min={TASK_STORY_POINTS_MIN}
            max={TASK_STORY_POINTS_MAX}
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
  );

  const saveErrorMessage = saveError && (
    <p className="text-sm text-destructive" role="alert">
      {errorMessage(saveError.cause, "saveError")}
    </p>
  );

  const cronFields = (
    <fieldset className="space-y-3" aria-labelledby={`${formId}-when`}>
      <span id={`${formId}-when`} className="text-sm font-medium">{t("when")}</span>
      {view.mode === "text" ? (
        <p id={`${formId}-builder-hint`} className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          {t("notRepresentable")}
        </p>
      ) : (
        <>
          <fieldset disabled={!builderUsable} className="min-w-0">
            <PresetScheduleBuilder
              idPrefix={`${formId}-builder`}
              preset={view.mode === "custom" ? "custom" : view.preset}
              model={view.model}
              selectsDisabled={saving || !builderUsable}
              onChange={updateFromBuilder}
            />
          </fieldset>
          {!builderUsable && (
            <p id={`${formId}-builder-hint`} className="text-xs text-muted-foreground">{t("builderPaused")}</p>
          )}
        </>
      )}
      <div className="grid gap-2">
        <Label htmlFor={`${formId}-cron`}>{t("cron")}</Label>
        <Input
          id={`${formId}-cron`}
          className="font-mono"
          value={cron}
          placeholder={t("cronExample")}
          onChange={(event) => updateFromText(event.target.value)}
          aria-invalid={cronMessage !== null}
          aria-describedby={[
            cronMessage !== null && `${formId}-cron-error`,
            (view.mode === "text" || !builderUsable) && `${formId}-builder-hint`,
          ].filter(Boolean).join(" ") || undefined}
          required
        />
        {cronMessage !== null && (
          <p id={`${formId}-cron-error`} role="alert" className="text-sm text-destructive">{cronMessage}</p>
        )}
      </div>
    </fieldset>
  );

  const panels: Record<EditorTab, ReactNode> = {
    overview: (
      <>
        <div className="space-y-4">{identityFields}</div>
        {templateFields}
        <div className="border-t pt-4">{switches}</div>
      </>
    ),
    calendar: (
      <>
        <NextRuns
          idPrefix={`${formId}-preview`}
          timezone={previewTimezone}
          preview={cronPreview}
          errorMessage={(error) => errorMessage(error, "previewError")}
        />
        {/* Stays mounted while the preview reloads or fails transiently, so the paged month survives edits. */}
        {!cronPreview.rejected && (
          <ScheduleCalendar cron={cronIssue === null ? previewCron : ""} timezone={previewTimezone} />
        )}
      </>
    ),
    cron: (
      <>
        {cronFields}
        {timezoneField}
      </>
    ),
  };

  const oneTimeForm = (
    <form id={formId} onSubmit={submit} className="space-y-5">
      {saveErrorMessage}
      <fieldset disabled={saving} className="space-y-4">
        {identityFields}
        <div className="grid gap-2">
          <Label htmlFor={`${formId}-when`}>{at("when")}</Label>
          <Input id={`${formId}-when`} value={when} required maxLength={200}
            onChange={(event) => setWhen(event.target.value)} aria-describedby={`${formId}-hint`} />
          <p className="text-sm text-muted-foreground" id={`${formId}-hint`}>{at("hint")}</p>
        </div>
        {timezoneField}
        <div className="space-y-1.5 rounded-md border bg-muted/40 p-3" aria-live="polite" aria-atomic="true">
          <p className="text-sm font-medium">{at("resolved")}</p>
          {valid && !preview && <p>{t("previewLoading")}</p>}
          {valid && preview && "error" in preview && (
            <p role="alert" className="text-destructive">{errorMessage(preview.error, "previewError")}</p>
          )}
          {resolved && <>
            <time dateTime={resolved.instant}>{resolved.wallClock.replace("T", " ")} · {resolved.timezone}</time>
            {resolved.adjustment !== "none" && <p>{at(resolved.adjustment)}</p>}
            {expired === resolved && <p role="alert" className="text-destructive">{at("past")}</p>}
          </>}
        </div>
        {switches}
      </fieldset>
      {templateFields}
    </form>
  );

  const tabbedForm = (
    <Tabs value={tab} onValueChange={(value) => changeTab(value as EditorTab)} className="min-h-0 flex-1 gap-0">
      <div className="shrink-0 space-y-2 border-b px-4 py-3 sm:px-6">
        <TabsList aria-label={t("tabs.label")} className="flex h-auto w-full items-stretch">
          {EDITOR_TABS.map((value) => (
            <TabsTrigger key={value} value={value}
              className="min-h-7 flex-auto gap-1 px-1.5 text-xs break-keep whitespace-normal [overflow-wrap:normal] sm:gap-1.5 sm:px-2 sm:text-sm">
              {t(`tabs.${value}`)}
              {needsAttention[value] && (
                <>
                  <CircleAlert aria-hidden="true" className="size-3.5 text-destructive" />
                  <span className="sr-only">{t("tabs.needsAttention")}</span>
                </>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="space-y-2 max-sm:px-2">
          <ScheduleSummary summary={summary} timezone={previewTimezone} problem={problem} />
          {saveErrorMessage}
        </div>
      </div>
      <form
        id={formId}
        ref={scrollRef}
        onSubmit={submit}
        onInvalid={revealInvalidField}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-4"
      >
        <fieldset disabled={saving} className="min-w-0">
          {/* All three stay mounted: hidden fields keep their native checks and the calendar keeps its month. */}
          {EDITOR_TABS.map((value) => (
            <TabsContent key={value} value={value} forceMount hidden={value !== tab} data-editor-tab={value}
              className="space-y-5 rounded-sm focus-visible:ring-[3px] focus-visible:ring-ring/50">
              {panels[value]}
            </TabsContent>
          ))}
        </fieldset>
      </form>
    </Tabs>
  );

  return (
    <ScrollableDialog
      open
      onOpenChange={(open) => { if (!saving) onOpenChange(open); }}
      className={cn("sm:max-w-2xl", !oneTime && "h-[min(85svh,54rem)]")}
      bodyClassName={oneTime ? undefined : "flex flex-col overflow-hidden p-0"}
      showCloseButton={false}
      // The tabs come first in the dialog, but typing starts in the name field.
      onOpenAutoFocus={oneTime ? undefined : (event) => {
        event.preventDefault();
        nameRef.current?.focus();
        nameRef.current?.select();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <>
          <ScrollableDialogTitle>{atJob ? at(schedule ? "edit" : "create") : t(schedule ? "editTitle" : "createTitle")}</ScrollableDialogTitle>
          <ScrollableDialogDescription className={oneTime ? undefined : "max-sm:sr-only"}>{atJob ? at("description") : t("description")}</ScrollableDialogDescription>
        </>
      }
      footer={
        <div className={oneTime ? "contents" : "flex w-full gap-2 max-sm:*:flex-1 sm:justify-end"}>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" form={formId} disabled={!canSave}>
            {saving ? tCommon("saving") : tCommon(schedule ? "save" : "create")}
          </Button>
        </div>
      }
    >
      {oneTime ? oneTimeForm : tabbedForm}
    </ScrollableDialog>
  );
}
