"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert, GitBranch } from "lucide-react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { authFetch } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import type { PullRequestStatus } from "@/services/git-hosts/provider";
import type { RecordRefusal } from "@/services/idea-branches/record.service";
import type { RepositoryRef } from "@/services/idea-branches/view.service";
import type { RecordView } from "./branches-section";
import { allGitHostNames, gitHost } from "./git-hosts";

const STATUSES: PullRequestStatus[] = ["draft", "open", "approved", "merged", "closed"];
type Field = "repository" | "branch" | "pullRequest";
const FIELD_OF: Record<RecordRefusal, Field> = {
  unknown_host: "repository", invalid: "repository", branch_invalid: "branch", branch_taken: "branch",
  not_a_pull_request: "pullRequest", other_repository: "pullRequest", pull_request_taken: "pullRequest",
};
type Failure = { reason: RecordRefusal; found?: string; expected?: string } | { reason: "gone" | "not_saved" };
const fieldOf = (failure: Failure | null): Field | undefined => failure ? FIELD_OF[failure.reason as RecordRefusal] : undefined;

/** Null when it was saved. */
async function send(method: "POST" | "PATCH" | "DELETE", url: string, body?: object): Promise<Failure | null> {
  const response = await authFetch(url, {
    method, cache: "no-store", ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  }).catch(() => null);
  const result = await response?.json().catch(() => null);
  if (response?.ok && result?.success) return null;
  const details = result?.error?.details;
  if (typeof details?.reason === "string" && Object.hasOwn(FIELD_OF, details.reason)) return details;
  return { reason: response?.status === 404 ? "gone" : "not_saved" };
}

function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-[13px] leading-5 text-destructive dark:text-[#F28B8B]">
      <CircleAlert aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

const labelClass = "text-[13px] font-medium text-foreground";
const inputClass = "bg-card shadow-none dark:bg-card md:text-[13px]";
const helpClass = "text-xs leading-[18px] text-muted-foreground";
const dialogClass = "bg-card sm:max-w-[480px]";

interface RecordDialogProps {
  ideaUuid: string;
  editing: { repository: RepositoryRef; record: RecordView } | null;
  onClose: () => void;
  /** The dialog is gone: put the focus back. */
  onClosed: () => void;
  onSaved: () => void;
}

/** Adds a record, or corrects one. Mount it to open it. */
export function RecordDialog({ ideaUuid, editing, onClose, onClosed, onSaved }: RecordDialogProps) {
  const t = useTranslations("branches");
  const tc = useTranslations("common");
  const before = editing && {
    branch: editing.record.branch, link: editing.record.pullRequest?.url ?? "", status: editing.record.status.status,
  };
  const [repository, setRepository] = useState("");
  const [branch, setBranch] = useState(before?.branch ?? "");
  const [link, setLink] = useState(before?.link ?? "");
  const [status, setStatus] = useState<PullRequestStatus>(before?.status ?? "open");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saving, setSaving] = useState(false);
  const host = editing ? gitHost(editing.repository.hostId).name : allGitHostNames;
  const isComplete = !!branch.trim() && (!!editing || !!repository.trim());

  function changes() {
    const pullRequestUrl = link.trim();
    if (!before) return { repository: repository.trim(), branch: branch.trim(), ...(pullRequestUrl && { pullRequestUrl, status }) };
    // Only what changed: sending the shown status again would replace who reported it.
    const isOtherLink = pullRequestUrl !== before.link;
    return {
      ...(branch.trim() !== before.branch && { branch: branch.trim() }),
      ...(isOtherLink && { pullRequestUrl: pullRequestUrl || null }),
      ...(pullRequestUrl && (isOtherLink || status !== before.status) && { status }),
    };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    // A dialog is a child of the panel for React, also when that panel is a form.
    event.stopPropagation();
    if (saving || !isComplete) return;
    const body = changes();
    if (!Object.keys(body).length) return onClose();
    setSaving(true);
    setFailure(null);
    const url = `/api/ideas/${ideaUuid}/branches`;
    const failed = editing ? await send("PATCH", `${url}/${editing.record.uuid}`, body) : await send("POST", url, body);
    if (!failed) return onSaved();
    setSaving(false);
    setFailure(failed);
    const field = fieldOf(failed);
    if (field) document.getElementById(`branch-record-${field}`)?.focus();
  }

  const texts = { host, found: "", expected: "", ...failure };
  const field = (name: Field, label: string, help: string | null, input: { value: string; onChange: (value: string) => void; className?: string; required?: boolean }) => {
    const id = `branch-record-${name}`;
    const isWrong = fieldOf(failure) === name;
    return (
      <div className="space-y-2">
        <Label htmlFor={id} className={labelClass}>{label}{input.required && " *"}</Label>
        <Input id={id} value={input.value} required={input.required} autoComplete="off" spellCheck={false} aria-invalid={isWrong}
          aria-describedby={cn(isWrong && `${id}-error`, help && `${id}-help`) || undefined} className={cn(inputClass, input.className)}
          onChange={(event) => { input.onChange(event.target.value); setFailure(null); }} />
        {isWrong && (
          <p id={`${id}-error`} className="flex items-start gap-1.5 text-xs leading-[18px] text-destructive dark:text-[#F28B8B]">
            <CircleAlert aria-hidden="true" className="mt-[3px] size-3 shrink-0" />{t(`errors.${failure!.reason as RecordRefusal}.field`, texts)}
          </p>
        )}
        {help && <p id={`${id}-help`} className={helpClass}>{help}</p>}
      </div>
    );
  };

  const HostIcon = editing && gitHost(editing.repository.hostId).icon;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className={cn(dialogClass, "max-h-[90svh] overflow-y-auto")} onCloseAutoFocus={onClosed} aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{t(editing ? "editTitle" : "add")}</DialogTitle></DialogHeader>
        <form onSubmit={submit} noValidate className="space-y-4">
          {failure && <ErrorBox>{fieldOf(failure) ? t(`errors.${failure.reason as RecordRefusal}.summary`, texts) : t(`errors.${failure.reason as "gone" | "not_saved"}`)}</ErrorBox>}
          {editing && HostIcon ? (
            <div className="space-y-2">
              <p className={labelClass}>{t("repository")}</p>
              <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
                <HostIcon aria-hidden="true" className="size-3.5 shrink-0" /><span className="min-w-0 wrap-anywhere">{editing.repository.repo}</span>
              </p>
              <p className={helpClass}>{t("repositoryFixed")}</p>
            </div>
          ) : field("repository", t("repository"), t("repositoryHelp", { host }), { value: repository, onChange: setRepository, required: true })}
          {field("branch", t("branch"), null, { value: branch, onChange: setBranch, required: true, className: "font-mono md:text-xs" })}
          {field("pullRequest", t("pullRequestLink"), t(before?.link ? "otherPullRequestHelp" : "pullRequestHelp"), { value: link, onChange: setLink })}
          <div className="space-y-2">
            <Label htmlFor="branch-record-status" className={labelClass}>{t("statusLabel")}</Label>
            <Select value={status} disabled={!link.trim()} onValueChange={(value) => { setStatus(value as PullRequestStatus); setFailure(null); }}>
              <SelectTrigger id="branch-record-status" aria-describedby="branch-record-status-help" className={cn("w-full text-[13px]", inputClass)}><SelectValue /></SelectTrigger>
              <SelectContent>{STATUSES.map((value) => <SelectItem key={value} value={value}>{t(`status.${value}`)}</SelectItem>)}</SelectContent>
            </Select>
            <p id="branch-record-status-help" className={helpClass}>{t("statusHelp", { host })}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="bg-card text-[13px] shadow-none dark:bg-card" disabled={saving} onClick={onClose}>{tc("cancel")}</Button>
            <Button type="submit" className="text-[13px]" disabled={saving || !isComplete}>{saving ? tc("saving") : editing ? tc("save") : t("addAction")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface RemoveDialogProps {
  ideaUuid: string;
  repository: RepositoryRef;
  /** Null removes the repository itself, which has no records. */
  record: RecordView | null;
  onClose: () => void;
  /** The question is gone: put the focus back. */
  onClosed: () => void;
  onRemoved: () => void;
}

/** Asks before it removes a record or an empty repository. Mount it to open it. */
export function RemoveDialog({ ideaUuid, repository, record, onClose, onClosed, onRemoved }: RemoveDialogProps) {
  const t = useTranslations("branches");
  const tc = useTranslations("common");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [removing, setRemoving] = useState(false);
  const { repo, hostId } = repository;
  const host = gitHost(hostId).name;

  async function remove() {
    if (removing) return;
    setRemoving(true);
    setFailure(null);
    const failed = await send("DELETE", `/api/ideas/${ideaUuid}/${record ? `branches/${record.uuid}` : `repositories/${repository.uuid}`}`);
    // Someone else removed it already.
    if (!failed || failed.reason === "gone") return onRemoved();
    setRemoving(false);
    setFailure(failed);
  }

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !removing) onClose(); }}>
      <AlertDialogContent className={cn(dialogClass, "data-[size=default]:sm:max-w-[480px]")} onCloseAutoFocus={onClosed}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(record ? "removeTitle" : "removeRepositoryTitle")}</AlertDialogTitle>
          <AlertDialogDescription className="text-[13px] leading-5">
            {!record ? t("removeRepositoryText", { repo, host })
              : record.pullRequest ? t("removePullRequestText", { number: record.pullRequest.number, repo, host }) : t("removeBranchText", { repo, host })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {record && (
          <p className="flex items-start gap-2 rounded-md border border-border bg-background px-2.5 py-[5px]">
            <GitBranch aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
            <span className="min-w-0 font-mono text-xs leading-[18px] wrap-anywhere">{record.branch}</span>
          </p>
        )}
        {failure && <ErrorBox>{t("errors.not_saved")}</ErrorBox>}
        <AlertDialogFooter>
          <AlertDialogCancel className="bg-card text-[13px] shadow-none dark:bg-card" disabled={removing}>{tc("cancel")}</AlertDialogCancel>
          {/* Not AlertDialogAction: that closes the question before the answer of the server is there. */}
          <Button type="button" variant="destructive" className="text-[13px]" disabled={removing} onClick={() => void remove()}>{t("removeAction")}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
