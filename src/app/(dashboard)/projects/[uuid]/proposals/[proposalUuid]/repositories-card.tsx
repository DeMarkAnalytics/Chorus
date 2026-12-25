"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert, ExternalLink, FolderGit2, Github, X, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { notifyProposalDesignChanged } from "@/components/design-links/api";
import { useRealtimeEntityEvent } from "@/contexts/realtime-context";
import type { ProposalRepository } from "@/services/idea-branches/repositories";
import { changeProposalRepositoryAction, getProposalRepositoriesAction } from "./actions";

const hostIcons: Record<string, LucideIcon> = { github: Github };
const rowClass = "flex h-8 items-center gap-2 rounded-lg border border-border bg-background pl-2.5 text-xs font-medium text-foreground";

function RepositoryName({ hostId, repo }: ProposalRepository) {
  const Icon = hostIcons[hostId] ?? FolderGit2;
  return (
    <>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={repo}>{repo}</span>
    </>
  );
}

interface RepositoriesCardProps {
  proposalUuid: string;
  repositories: ProposalRepository[];
  status: string;
  canEditProject: boolean;
  /** Approval copies the list to an idea, so not for a proposal based on documents. */
  basedOnIdea: boolean;
}

/** The repositories a proposal changes. They can be changed only while it is a draft. */
export function RepositoriesCard({ proposalUuid, repositories, status, canEditProject, basedOnIdea }: RepositoriesCardProps) {
  const t = useTranslations("proposals.repositories");
  const [list, setList] = useState(repositories);
  const [fromPage, setFromPage] = useState(repositories);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, startSaving] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);
  const isDraft = status === "draft";
  const canEdit = canEditProject && isDraft;

  // The page was loaded again.
  if (repositories !== fromPage) {
    setFromPage(repositories);
    setList(repositories);
  }

  const lastRead = useRef(0);
  useRealtimeEntityEvent("proposal", proposalUuid, async () => {
    const read = ++lastRead.current;
    const latest = await getProposalRepositoriesAction(proposalUuid).catch(() => null);
    if (latest && read === lastRead.current) setList(latest);
  });

  // The submission checklist has a line for an empty list.
  const isEmpty = list.length === 0;
  const wasEmpty = useRef(isEmpty);
  useEffect(() => {
    if (wasEmpty.current === isEmpty) return;
    wasEmpty.current = isEmpty;
    notifyProposalDesignChanged();
  }, [isEmpty]);

  function save(change: "add" | "remove", repository: string, onSaved?: () => void) {
    if (isSaving) return;
    startSaving(async () => {
      const result = await changeProposalRepositoryAction(proposalUuid, change, repository).catch(() => null);
      if (result?.success) {
        setList(result.repositories);
        setError(null);
        onSaved?.();
      } else {
        setError(result?.error ?? t("saveFailed"));
      }
      inputRef.current?.focus();
    });
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (value.trim()) save("add", value, () => setValue((current) => (current === value ? "" : current)));
  }

  const hint = !isDraft ? t("readOnly") : basedOnIdea ? t("help") : t("helpDocument");
  return (
    <Card className="border-[#E5E2DC] dark:border-[#2a2a2e] shadow-none rounded-2xl gap-0 py-0 overflow-hidden">
      <CardHeader className="border-b border-secondary px-5 py-4">
        <div className="flex items-center gap-2">
          <FolderGit2 aria-hidden="true" className="h-4 w-4 text-primary" />
          <CardTitle className="text-[13px] font-semibold text-foreground">{t("title")}</CardTitle>
          <Badge variant="secondary" className="border-0 bg-secondary text-[11px] font-medium text-muted-foreground">{list.length}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 px-5 py-4">
        {isEmpty ? (
          <p className="text-xs italic leading-[18px] text-muted-foreground">{canEdit ? t("empty") : t("emptyReadOnly")}</p>
        ) : (
          <ul className="space-y-2">
            {list.map((repository) => (
              <li key={repository.url}>
                {canEdit ? (
                  <div className={`${rowClass} pr-1`}>
                    <RepositoryName {...repository} />
                    <Button
                      type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" disabled={isSaving}
                      aria-label={t("remove", { repo: repository.repo })}
                      onClick={() => save("remove", repository.url)}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                ) : (
                  <a href={repository.url} target="_blank" rel="noopener noreferrer" className={`${rowClass} pr-2.5 transition-colors hover:bg-secondary`}>
                    <RepositoryName {...repository} />
                    <ExternalLink aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <form onSubmit={add} className="space-y-2">
            <div className="flex gap-2">
              <Input
                ref={inputRef} value={value} placeholder={t("placeholder")} aria-label={t("inputLabel")} autoComplete="off" spellCheck={false}
                aria-invalid={!!error} aria-describedby={error ? "repositories-error" : undefined} className="bg-card shadow-none dark:bg-card md:text-[13px]"
                onChange={(event) => { setValue(event.target.value); setError(null); }}
              />
              <Button type="submit" variant="outline" disabled={isSaving || !value.trim()} className="bg-card px-3 text-[13px] shadow-none disabled:opacity-100 dark:bg-card">
                {t("add")}
              </Button>
            </div>
            {error && (
              <p id="repositories-error" role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
                <CircleAlert aria-hidden="true" className="mt-px size-3 shrink-0" />{error}
              </p>
            )}
          </form>
        )}
        <p className="text-[11px] leading-[18px] text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  );
}
