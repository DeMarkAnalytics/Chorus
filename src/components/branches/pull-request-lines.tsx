"use client";

// What stands below the label of a pull request, and whether Chorus watches it.

import { useFormatter, useTranslations } from "next-intl";
import { BellOff, BellRing, CircleX, EyeOff, FileDiff, GitCommitHorizontal, GitCompareArrows, Hourglass, LoaderCircle } from "lucide-react";
import type { PullRequestLine } from "@/services/idea-branches/shown-pull-request";
import type { WatchStatus } from "@/services/pull-request-watch.service";
import { Line, TextLink } from "./record-parts";

// Somebody has to act: the warning text role. A failed check: the error text role.
const amber = "text-warning-text";
const red = "text-error-text";

function FailedChecks({ line: { count, named, more }, url }: { line: Extract<PullRequestLine, { kind: "checks_failed" }>; url: string | null }) {
  const t = useTranslations("branches.lines");
  const names = [...named, ...(more ? [{ name: t("more", { count: more }), url }] : [])];
  return (
    <>
      {t("checksFailed", { count })}{" "}
      <span className="max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-8">
        {names.map((entry, index) => (
          <span key={index}>{entry.url ? <TextLink href={entry.url} icon={false}>{entry.name}</TextLink> : entry.name}{index < names.length - 1 && <span className="max-sm:hidden">{t("separator")}</span>}</span>
        ))}
      </span>
    </>
  );
}

/** `url`: of the pull request. `host`: the name of its Git host. */
export function PullRequestLines({ lines, url, host }: { lines: PullRequestLine[]; url: string | null; host: string }) {
  const t = useTranslations("branches");
  return lines.map((line) => {
    switch (line.kind) {
      case "changes_requested":
        return (
          <Line key={line.kind} icon={FileDiff} iconClass={amber}>
            {line.by ? t("lines.changesRequestedBy", { name: line.by }) : t("lines.changesRequested")}{" "}
            {line.url && <TextLink href={line.url}>{t("lines.openReview")}</TextLink>}
          </Line>
        );
      case "checks_failed": return <Line key={line.kind} icon={CircleX} iconClass={red}><FailedChecks line={line} url={url} /></Line>;
      case "checks_running": return <Line key={line.kind} icon={LoaderCircle}>{t("lines.checksRunning")}</Line>;
      case "checks_unreadable": return <Line key={line.kind} icon={EyeOff} muted>{t("lines.checksUnreadable")}</Line>;
      case "conflict": return <Line key={line.kind} icon={GitCompareArrows} iconClass={amber}>{t("lines.conflict")}</Line>;
      case "older_approval": return <Line key={line.kind} icon={GitCommitHorizontal}>{t("lines.olderApproval", { commit: line.sha.slice(0, 7) })}</Line>;
      case "waiting_for_host": return <Line key={line.kind} icon={Hourglass} muted>{t("review.waitingForHost", { host })}</Line>;
    }
  });
}

/** Who is woken when the pull request needs work, or why nobody is. Nothing while Chorus is about to read it for the first time. */
export function WatchNote({ watch: { active, reason, wakes }, host }: { watch: WatchStatus; host: string }) {
  const t = useTranslations("branches.watch");
  const names = useFormatter().list(wakes);
  if (active) {
    return (
      <p className="flex items-start gap-1.5 text-[11px] leading-[17px] text-muted-foreground">
        <BellRing aria-hidden="true" className="mt-[2.5px] size-3 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{wakes.length ? t("active", { names }) : t("activeForPerson")}</span>
      </p>
    );
  }
  if (reason !== "not_connected" && reason !== "no_access" && reason !== "token_refused") return null;
  return (
    <div role="note" className={`flex items-start gap-2 rounded-md border border-warning-border bg-warning-surface px-3 py-2 text-xs leading-[18px] ${amber}`}>
      <BellOff aria-hidden="true" className="mt-[3px] size-3 shrink-0" />
      <div className="min-w-0 wrap-anywhere">
        <p className="font-medium">{t("title")}</p>
        <p>{t(`reason.${reason}`, { host })} {wakes.length ? t("notWoken", { count: wakes.length, names }) : t("nobodyTold")}</p>
      </div>
    </div>
  );
}
