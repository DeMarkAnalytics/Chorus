import { useRef, useState } from "react";
import { useTranslations, useFormatter } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import type { UpdateAtJobInput } from "@/services/at-job.service";
import { templateValues } from "./template-values";
import { ViewOnlyBadge } from "./schedule-card";
import { ScheduleEditor } from "./schedule-editor";
import type { AtJobDto, ScheduleProject } from "./schedule-types";
import { scheduleRequest, usePollingQuery } from "./use-schedules";

export function useAtJobActions() {
  const t = useTranslations("schedules");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const reload = () => setRevision((n) => n + 1);

  async function act(job: AtJobDto, action: "run" | "pause" | "resume" | "delete") {
    const remove = action === "delete";
    if (remove && !window.confirm(t("at.confirm", { name: job.name }))) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await scheduleRequest<{ outcome?: string } | null>(
        `/${job.uuid}${remove ? "" : "/" + action}`, { method: remove ? "DELETE" : "POST" }, "at-jobs",
      );
      setFailed(result?.outcome === "failed");
    } catch {
      setFailed(true);
    } finally {
      reload();
      setBusy(false);
    }
  }

  return { revision, reload, busy, failed, setFailed, act };
}

export function AtJobs({ projects, canEditAny, viewOnly, refreshSession, actions }: {
  actions: ReturnType<typeof useAtJobActions>;
  projects: ScheduleProject[];
  canEditAny: boolean;
  /** The projects have loaded and the viewer can edit none of them. */
  viewOnly: boolean;
  refreshSession?: () => Promise<boolean>;
}) {
  const t = useTranslations("schedules");
  const format = useFormatter();
  const [project, setProject] = useState("");
  const [state, setState] = useState("");
  const [editor, setEditor] = useState<AtJobDto | null>();
  const focus = useRef<HTMLButtonElement | null>(null);
  const { revision, reload, busy, failed, setFailed, act } = actions;
  const params = new URLSearchParams();
  if (project) params.set("projectUuid", project);
  if (state) params.set("state", state);
  const jobs = usePollingQuery<AtJobDto[]>(params.size ? `?${params}` : "", revision, refreshSession, "at-jobs");
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="schedules-heading" className="text-2xl font-semibold">{t("at.tab")}</h1>
        {viewOnly ? <ViewOnlyBadge /> : <Button disabled={busy || !canEditAny} onClick={(event) => {
          focus.current = event.currentTarget;
          setEditor(null);
        }}>{t("at.create")}</Button>}
      </header>
      <div className="flex flex-wrap gap-3">
        <Select value={project || "all"} onValueChange={(value) => setProject(value === "all" ? "" : value)}>
          <SelectTrigger aria-label={t("filterProject")}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("allProjects")}</SelectItem>
            {projects.map((p) => <SelectItem key={p.uuid} value={p.uuid}>{p.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={state || "all"} onValueChange={(value) => setState(value === "all" ? "" : value)}>
          <SelectTrigger aria-label={t("at.state")}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("at.all")}</SelectItem>
            <SelectItem value="pending">{t("at.pending")}</SelectItem>
            <SelectItem value="paused">{t("paused")}</SelectItem>
            <SelectItem value="missed">{t("at.missed")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {failed && <p role="alert">{t("at.error")}</p>}
      {jobs.status === "loading" && <p role="status">{t("loading")}</p>}
      {jobs.status === "forbidden" && <p role="alert">{t("forbidden")}</p>}
      {jobs.status === "error" && <p role="alert">{t("loadError")} <Button onClick={reload}>{t("retry")}</Button></p>}
      {jobs.data?.length === 0 && <p>{t("at.empty")}</p>}
      <ul className="divide-y rounded-lg border empty:hidden">
        {jobs.data?.map((job) => {
          const owner = projects.find((p) => p.uuid === job.projectUuid);
          const missed = job.state === "missed";
          return (
            <li key={job.uuid} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="min-w-0 space-y-1 break-words">
                <strong>{job.name}</strong> · {owner?.name ?? job.projectUuid}
                <p className="text-sm">
                  <span className={missed ? "font-semibold text-destructive" : "font-medium"}>
                    {t(missed ? "at.missed" : job.enabled ? "at.pending" : "paused")}
                  </span> · <time dateTime={job.runAt}>{format.dateTime(new Date(job.runAt), {
                    dateStyle: "medium", timeStyle: "short", timeZone: job.timezone,
                  })}</time> · {job.timezone}
                </p>
                {job.lastError && <p className="text-sm text-destructive">{job.lastError}</p>}
              </div>
              {owner?.canEdit && <fieldset disabled={busy} className="flex flex-wrap gap-2" aria-label={job.name}>
                {!missed && <>
                  <Button size="sm" variant="outline" onClick={(event) => {
                    focus.current = event.currentTarget;
                    setEditor(job);
                  }}>{t("edit")}</Button>
                  <Button size="sm" variant="outline" onClick={() => act(job, job.enabled ? "pause" : "resume")}>
                    {t(job.enabled ? "pause" : "resume")}
                  </Button>
                </>}
                <Button size="sm" onClick={() => act(job, "run")}>{t(missed ? "at.late" : "runNow")}</Button>
                <Button size="sm" variant="ghost" onClick={() => act(job, "delete")}>{t(missed ? "at.dismiss" : "delete")}</Button>
              </fieldset>}
            </li>
          );
        })}
      </ul>
      {editor !== undefined && <ScheduleEditor open schedule={null} projects={projects}
        onOpenChange={(open) => { if (!open) setEditor(undefined); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); focus.current?.focus(); }}
        atJob={{ job: editor, save: async ({ projectUuid, ...input }) => {
          if (editor) {
            const changes: UpdateAtJobInput = {};
            for (const field of ["name", "assigneeUuid", "enabled"] as const) {
              if (input[field] !== editor[field]) Object.assign(changes, { [field]: input[field] });
            }
            // Sending a time re-arms missed jobs and clears the last error.
            if (input.local !== editor.runAt || input.timezone !== editor.timezone) {
              changes.local = input.local;
              changes.timezone = input.timezone;
            }
            if (JSON.stringify(templateValues(input.template)) !== JSON.stringify(templateValues(editor.template))) {
              changes.template = input.template;
            }
            if (!Object.keys(changes).length) return;
            await scheduleRequest("/" + editor.uuid, { method: "PATCH", body: JSON.stringify(changes) }, "at-jobs");
          } else {
            await scheduleRequest("", { method: "POST", body: JSON.stringify({ projectUuid, ...input }) }, "at-jobs");
          }
          setFailed(false);
          reload();
        } }}
      />}
    </div>
  );
}
