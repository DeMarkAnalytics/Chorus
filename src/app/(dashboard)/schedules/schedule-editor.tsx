"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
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
import type { CreateScheduleInput, ScheduleTemplate } from "@/services/schedule.service";
import { ScheduleCalendar } from "./schedule-calendar";
import type { ScheduleDto, ScheduleProject } from "./schedule-types";
import { scheduleRequest, ScheduleRequestError } from "./use-schedules";

type Assignee = { uuid: string; name: string };
type RequestResult<T> =
  | { key: string; data: T }
  | { key: string; error: unknown };

interface ScheduleEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  schedule: ScheduleDto | null;
  projects: ScheduleProject[];
  onSave: (input: CreateScheduleInput) => Promise<void>;
}

export function ScheduleEditor({ open, ...props }: ScheduleEditorProps) {
  return open ? <EditorForm key={props.schedule?.uuid ?? "create"} {...props} /> : null;
}

function EditorForm({ onOpenChange, onCloseAutoFocus, schedule, projects, onSave }: Omit<ScheduleEditorProps, "open">) {
  const t = useTranslations("schedules.editor");
  const tCommon = useTranslations("common");
  const tPriority = useTranslations("priority");
  const format = useFormatter();
  const formId = useId();
  const editableProjects = projects.filter((project) => project.canEdit);
  const [projectUuid, setProjectUuid] = useState(schedule?.projectUuid ?? "");
  const [assigneeUuid, setAssigneeUuid] = useState(schedule?.assigneeUuid ?? "");
  const [name, setName] = useState(schedule?.name ?? "");
  const [cron, setCron] = useState(schedule?.cron ?? "");
  const [timezone, setTimezone] = useState(schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC");
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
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
  const [previewResult, setPreviewResult] = useState<RequestResult<string[]> | null>(null);
  const previewCron = cron.trim();
  const previewTimezone = timezone.trim();
  const previewKey = JSON.stringify([previewCron, previewTimezone]);
  const preview = previewResult?.key === previewKey ? previewResult : null;
  const previewRejected = Boolean(preview && "error" in preview &&
    preview.error instanceof ScheduleRequestError && preview.error.reason);
  const options = assigneeResult?.key === projectUuid ? assigneeResult : null;
  const assignees = options && "data" in options ? options.data : [];
  const eligibleAssignee = assignees.some((agent) => agent.uuid === assigneeUuid);
  const canSave = !saving && projectUuid && eligibleAssignee && name.trim() && previewCron &&
    previewTimezone && title.trim() && hasNonEmptyAcceptanceCriteria(criteria) && preview && "data" in preview;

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
    if (!previewCron || !previewTimezone) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void scheduleRequest<string[]>("/preview", {
        method: "POST",
        body: JSON.stringify({ cron: previewCron, timezone: previewTimezone }),
        signal: controller.signal,
      }).then((data) => {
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
  }, [previewCron, previewTimezone, previewKey]);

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
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({
        projectUuid,
        assigneeUuid,
        name: name.trim(),
        cron: previewCron,
        timezone: previewTimezone,
        enabled,
        template: {
          title: title.trim(),
          description: description || null,
          priority,
          storyPoints: storyPoints === "" ? null : Number(storyPoints),
          acceptanceCriteriaItems: criteria.filter((item) => item.description.trim()),
        },
      });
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
          <ScrollableDialogTitle>{t(schedule ? "editTitle" : "createTitle")}</ScrollableDialogTitle>
          <ScrollableDialogDescription>{t("description")}</ScrollableDialogDescription>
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

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor={`${formId}-cron`}>{t("cron")}</Label>
              <Input
                id={`${formId}-cron`}
                className="font-mono"
                value={cron}
                placeholder={t("cronExample")}
                onChange={(event) => setCron(event.target.value)}
                required
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${formId}-timezone`}>{t("timezone")}</Label>
              <Input
                id={`${formId}-timezone`}
                value={timezone}
                placeholder={t("timezoneExample")}
                onChange={(event) => setTimezone(event.target.value)}
                required
              />
            </div>
          </div>
          <div className="space-y-1.5 rounded-md border bg-muted/40 p-3" aria-live="polite" aria-atomic="true">
            <p id={`${formId}-next-runs`} className="text-sm font-medium">{t("nextRuns")}</p>
            {(!previewCron || !previewTimezone) && <p className="text-sm text-muted-foreground">{t("previewPrompt")}</p>}
            {previewCron && previewTimezone && !preview && (
              <p className="text-sm text-muted-foreground">{t("previewLoading")}</p>
            )}
            {preview && "error" in preview && (
              <p className="text-sm text-destructive">
                {errorMessage(preview.error, "previewError")}
              </p>
            )}
            {preview && "data" in preview && (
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
          </div>
          {/* Stays mounted while the preview reloads or fails transiently, so the paged month survives edits. */}
          {!previewRejected && <ScheduleCalendar cron={previewCron} timezone={previewTimezone} />}
          <div className="flex items-center gap-2">
            <Switch id={`${formId}-enabled`} checked={enabled} onCheckedChange={setEnabled} />
            <Label htmlFor={`${formId}-enabled`}>{t("enabled")}</Label>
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
