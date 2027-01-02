"use client";

// The part of an approve window that shows what the design check found: the designs that changed since the proposal
// was submitted, with the submitted and the new picture side by side, and the designs that could not be checked.
// Used by the approve window of the proposal page and of the Pending page.

import { memo, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  AlertTriangle, CircleHelp, ExternalLink, ImageOff, Loader2, Maximize2, Minus, PencilLine, Plus, RefreshCw, SearchX, X,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DesignCheckState } from "@/hooks/use-design-check";
import { DESIGN_RESULTS_TO_CONFIRM } from "@/lib/design-check-counts";
import { cn } from "@/lib/utils";
import type { CheckedDesign, DesignCheck, DesignCheckPicture, DesignCheckResult } from "@/services/design-plugins/design-check.service";

// The results that need the approver's confirmation: the list that the server decides by.
const NEEDS_CONFIRMATION: ReadonlySet<DesignCheckResult> = new Set(DESIGN_RESULTS_TO_CONFIRM);
// The design tool gave no answer in time or failed. Other failures (no access, no editor open) are no outage.
const NO_ANSWER: ReadonlySet<string> = new Set(["timeout", "upstream"]);

// Status colors: light hue + dark: pair (CLAUDE.md dark-theme rules). Amber as the review notice and the Pending notices.
const AMBER_TITLE = "text-[#B26A00] dark:text-[#F0B860]";
const AMBER_PILL = "border-[#F3D98B] bg-[#FEF3C7] text-[#92400E] dark:border-[#5C4A1A] dark:bg-[#33290F] dark:text-[#F2C46D]";
const BLUE_PILL = "border-[#BBDEFB] bg-[#E3F2FD] text-[#1565C0] dark:border-[#1F3A5C] dark:bg-[#13253a] dark:text-[#5AA9F0]";
const NEUTRAL_PILL = "border-border bg-secondary text-muted-foreground";

type MarkKind = Exclude<DesignCheckResult, "same"> | "fresh";
const MARKS: Record<MarkKind, { icon: LucideIcon; className: string }> = {
  changed: { icon: PencilLine, className: AMBER_PILL },
  no_submitted_picture: { icon: ImageOff, className: AMBER_PILL },
  missing: { icon: SearchX, className: AMBER_PILL },
  added: { icon: Plus, className: BLUE_PILL },
  fresh: { icon: RefreshCw, className: BLUE_PILL },
  removed: { icon: Minus, className: NEUTRAL_PILL },
  unchecked: { icon: CircleHelp, className: NEUTRAL_PILL },
};

/** What the window lists of a check: the designs to confirm, the ones that were not checked, and the rest. */
export function designCheckParts(check: DesignCheck) {
  const toConfirm = check.designs.filter((design) => NEEDS_CONFIRMATION.has(design.result));
  const notChecked = check.designs.filter((design) => !design.checked);
  return {
    toConfirm,
    /** Every design without an answer, also one whose change Chorus already knows. */
    notChecked,
    /** The rows of the second box: designs without an answer whose stored pictures show no change. */
    uncheckedRows: check.designs.filter((design) => design.result === "unchecked"),
    same: check.designs.filter((design) => design.result === "same").length,
    /** A design that was listed before looks the same as at submission now, so it is no longer in the list. */
    sameIsNew: check.designs.some((design) => design.result === "same" && !!design.changedSinceShown),
  };
}

/** Whether the approve window is wide: while the check lists designs, which then show their pictures. */
export function designCheckIsWide(state: DesignCheckState): boolean {
  if (!state.check) return false;
  const { toConfirm, uncheckedRows } = designCheckParts(state.check);
  return toConfirm.length + uncheckedRows.length > 0;
}

function useTimeText() {
  const locale = useLocale();
  // The time in 24 hours, so a submission and a save of the same day compare at a glance.
  return (time: string) => new Date(time).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function Mark({ kind }: { kind: MarkKind }) {
  const t = useTranslations("designCheck.marks");
  const { icon: Icon, className } = MARKS[kind];
  return (
    <Badge variant="outline" className={cn("shrink-0 gap-1 rounded-full px-2 py-0.5 text-xs font-medium", className)} data-testid={`design-mark-${kind}`}>
      <Icon className="size-3" aria-hidden />
      {t(kind)}
    </Badge>
  );
}

/** `time` stands beside the label in the switch. `line` says both in one line, for a phone. */
interface LargePicture { imageUrl: string; label: string; time: string | null; line: string }
type OpenLarge = (target: LargeTarget, opener: HTMLElement) => void;

/** The pictures of one design that the large view switches between. A side without a picture is off. */
interface LargeTarget {
  title: string;
  subline: string;
  submitted: LargePicture | null;
  now: LargePicture | null;
  side: "submitted" | "now";
}

function BoxHead({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className={cn("flex items-center gap-1.5 font-semibold", AMBER_TITLE)}>
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {title}
      </div>
      <p className="pl-5 leading-normal text-muted-foreground">{children}</p>
      {action && <div className="pt-0.5 pl-5">{action}</div>}
    </div>
  );
}

function DesignName({ design }: { design: CheckedDesign }) {
  const t = useTranslations("designCheck");
  return (
    <div className="min-w-0">
      <p className="text-sm font-medium wrap-anywhere text-foreground">{design.title || t("untitled")}</p>
      <p className="text-xs text-muted-foreground">{sublineOf(design)}</p>
    </div>
  );
}

// As on the design card: the tool and the kind of the link.
const sublineOf = (design: CheckedDesign) => [design.providerName, design.kind].filter(Boolean).join(" · ");

/** A picture as on the design card. The whole picture opens the large view. */
function PictureTile({ picture, label, title, onOpen, busy, className }: {
  picture: DesignCheckPicture | null;
  label: string;
  title: string;
  /** Gets the picture's button: the focus goes back to it when the large view closes. */
  onOpen: (opener: HTMLElement) => void;
  /** The approval runs. Its answer can replace the list, and with it the button that a large view returns to. */
  busy: boolean;
  className?: string;
}) {
  const t = useTranslations("designCheck");
  const tCard = useTranslations("designLinks");
  if (!picture?.imageUrl) {
    return (
      <div className={cn("flex aspect-video flex-col items-center justify-center gap-1 rounded-lg border border-border bg-secondary text-xs text-muted-foreground", className)} data-testid="design-check-no-preview">
        <ImageOff className="h-5 w-5" aria-hidden />
        {tCard("noPreview")}
      </div>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={(event) => onOpen(event.currentTarget)}
      disabled={busy}
      aria-label={t("openLarge", { which: label, title })}
      className={cn("relative block aspect-video h-auto w-full overflow-hidden rounded-lg border border-border bg-secondary p-0 hover:bg-secondary disabled:opacity-100", className)}
      data-testid="design-check-picture"
    >
      {/* Lazy as on the design card: a long list loads the pictures that scroll into view. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={picture.imageUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" />
      <span className="absolute right-1.5 bottom-1.5 flex size-6 items-center justify-center rounded-md border border-border bg-background text-foreground">
        <Maximize2 className="size-3.5" aria-hidden />
      </span>
    </Button>
  );
}

function PictureLabel({ label, time }: { label: string; time?: ReactNode }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs">
      <span className="font-semibold text-foreground">{label}</span>
      {time && <span className="text-muted-foreground">{time}</span>}
    </p>
  );
}

// The place of a picture that Chorus does not have. On a phone its text stands as a line under the other picture.
function EmptyPlace({ text }: { text: string }) {
  return (
    <div className="flex aspect-video flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
      <ImageOff className="size-4" aria-hidden />
      {text}
    </div>
  );
}

function ChangedRow({ design, submittedAt, onOpen, busy }: { design: CheckedDesign; submittedAt: string | null; onOpen: OpenLarge; busy: boolean }) {
  const t = useTranslations("designCheck");
  const tCard = useTranslations("designLinks");
  const timeText = useTimeText();
  const title = design.title || t("untitled");
  const missing = design.result === "missing";
  const submittedTime = submittedAt ? timeText(submittedAt) : null;
  const savedTime = design.current?.savedAt ? t("saved", { time: timeText(design.current.savedAt) }) : design.current ? tCard("saveTimeUnknown") : null;
  // A design that is gone in the design tool has one picture: the last one, which an approval would approve.
  const nowLabel = missing ? t("lastPicture") : t("now");
  const nowTime = missing ? (design.current?.savedAt ? timeText(design.current.savedAt) : null) : savedTime;
  // What stands in the place of the picture that is not there.
  const emptyText = missing ? t("notFound")
    : design.result === "added" ? t("notLinked")
    : !design.submitted?.imageUrl ? t("noSubmittedPicture") : null;

  const large = (side: "submitted" | "now"): LargeTarget => ({
    title,
    subline: sublineOf(design),
    submitted: !missing && design.submitted?.imageUrl ? {
      imageUrl: design.submitted.imageUrl, label: t("submitted"), time: submittedTime, line: [t("submitted"), submittedTime].filter(Boolean).join(" "),
    } : null,
    now: design.current?.imageUrl ? {
      imageUrl: design.current.imageUrl, label: nowLabel, time: nowTime,
      line: missing ? [nowLabel, nowTime].filter(Boolean).join(" ") : design.current.savedAt ? t("large.savedLine", { time: timeText(design.current.savedAt) }) : tCard("saveTimeUnknown"),
    } : null,
    side,
  });

  const nowColumn = (
    <div className="space-y-1.5">
      <PictureLabel label={nowLabel} time={nowTime} />
      <PictureTile picture={design.current} label={nowLabel} title={title} busy={busy} onOpen={(opener) => onOpen(large("now"), opener)} />
    </div>
  );
  const emptyColumn = emptyText && (
    <div className="space-y-1.5 max-sm:hidden">
      {!missing && <PictureLabel label={t("submitted")} />}
      {/* Keeps the empty place level with the picture beside it, which has a line above it. */}
      {missing && <p className="text-xs" aria-hidden>&nbsp;</p>}
      <EmptyPlace text={emptyText} />
    </div>
  );

  // One mark stays beside the name, which then wraps. Several go under the name on a phone, where they don't fit beside it.
  const severalMarks = !!design.changedSinceShown || !design.checked;

  return (
    <li className="space-y-2 border-t border-border pt-3" data-testid="design-check-row" data-result={design.result}>
      <div className={cn("flex items-start justify-between gap-2", severalMarks && "max-sm:flex-wrap")}>
        <DesignName design={design} />
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {design.changedSinceShown && <Mark kind="fresh" />}
          {!design.checked && <Mark kind="unchecked" />}
          <Mark kind={design.result as MarkKind} />
        </div>
      </div>
      {design.result === "removed" ? (
        <p className="text-xs leading-normal text-muted-foreground">{t("removedText")}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {missing ? (
              <>
                {nowColumn}
                {emptyColumn}
              </>
            ) : (
              <>
                {emptyColumn || (
                  <div className="space-y-1.5">
                    <PictureLabel label={t("submitted")} time={submittedTime} />
                    <PictureTile picture={design.submitted} label={t("submitted")} title={title} busy={busy} onOpen={(opener) => onOpen(large("submitted"), opener)} />
                  </div>
                )}
                {nowColumn}
              </>
            )}
          </div>
          {emptyText && <p className="text-xs leading-normal text-muted-foreground sm:hidden">{emptyText}</p>}
        </>
      )}
    </li>
  );
}

function UncheckedRow({ design, submittedAt, onOpen, busy }: { design: CheckedDesign; submittedAt: string | null; onOpen: OpenLarge; busy: boolean }) {
  const t = useTranslations("designCheck");
  const timeText = useTimeText();
  const title = design.title || t("untitled");
  // Without an answer the stored pictures show no change, so with a picture from the submission the one shown is that picture.
  const fromSubmission = !!design.submitted;
  const time = fromSubmission ? submittedAt : design.current?.savedAt ?? null;
  const label = fromSubmission ? t("submitted") : t("now");
  const line = !design.current ? null
    : fromSubmission ? (time ? t("submittedPicture", { time: timeText(time) }) : t("submittedPictureNoTime"))
    : time ? t("newestPicture", { time: timeText(time) }) : t("newestPictureNoTime");
  const picture: LargePicture | null = design.current?.imageUrl && line ? {
    imageUrl: design.current.imageUrl, label, line,
    time: time ? (fromSubmission ? timeText(time) : t("saved", { time: timeText(time) })) : null,
  } : null;
  const large: LargeTarget = {
    title, subline: sublineOf(design), side: fromSubmission ? "submitted" : "now",
    submitted: fromSubmission ? picture : null, now: fromSubmission ? null : picture,
  };

  return (
    <li className="flex items-start gap-3 border-t border-border pt-3" data-testid="design-check-row" data-result={design.result}>
      <PictureTile picture={design.current} label={label} title={title} busy={busy} onOpen={(opener) => onOpen(large, opener)} className="w-[168px] shrink-0 max-sm:w-28" />
      <div className="flex min-w-0 flex-1 items-start justify-between gap-x-3 gap-y-1.5 max-sm:flex-col">
        <div className="min-w-0 space-y-0.5">
          <DesignName design={design} />
          {line && <p className="text-xs text-muted-foreground">{line}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {design.changedSinceShown && <Mark kind="fresh" />}
          <Mark kind="unchecked" />
        </div>
      </div>
    </li>
  );
}

const BOX = "space-y-3 rounded-lg border border-border bg-secondary/50 p-3 text-xs";

/**
 * Between the review notice and the note field of an approve window. Nothing for a proposal without designs. Once
 * the check found no change, nothing to see: only the line for screen readers, and after a refused approval the
 * notice that the designs look the same again. `busy` is true while the approval runs.
 *
 * Memoized: the state changes only with the check, so typing the note doesn't draw the list again.
 */
export const DesignCheckBlock = memo(function DesignCheckBlock({ state, busy }: { state: DesignCheckState; busy: boolean }) {
  const t = useTranslations("designCheck");
  const [large, setLarge] = useState<{ target: LargeTarget; opener: HTMLElement } | null>(null);
  const openLarge: OpenLarge = (target, opener) => setLarge({ target, opener });
  if (state.status === "off") return null;

  const checkAgain = (
    <Button type="button" variant="outline" size="sm" onClick={state.checkAgain} disabled={busy} data-testid="design-check-again">
      <RefreshCw aria-hidden />
      {t("checkAgain")}
    </Button>
  );

  let announcement = "";
  let body: ReactNode = null;
  if (state.status === "checking") {
    announcement = t("checking");
    body = (
      <div className="space-y-1 text-xs text-muted-foreground" data-testid="design-check-checking">
        <div className="flex items-center gap-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {t("checking")}
        </div>
        {state.slow && <p className="pl-[22px]" data-testid="design-check-slow">{t("checkingSlow")}</p>}
      </div>
    );
  } else if (state.status === "failed") {
    announcement = t("uncheckedTitle");
    body = (
      <div className={BOX} data-testid="design-check-failed">
        <BoxHead title={t("uncheckedTitle")} action={checkAgain}>{t("failedText")}</BoxHead>
      </div>
    );
  } else if (state.check) {
    const { check } = state;
    const { toConfirm, notChecked, uncheckedRows, same, sameIsNew } = designCheckParts(check);
    const uncompared = toConfirm.length > 0 && toConfirm.every((design) => design.result === "no_submitted_picture");
    const changedTitle = t(uncompared ? "uncomparedTitle" : "changedTitle", { count: toConfirm.length });
    const uncheckedTitle = notChecked.every((design) => NO_ANSWER.has(design.failure ?? "")) ? t("noAnswerTitle") : t("uncheckedTitle");
    // The text of the second box counts its own rows. Without rows, every design without an answer stands in the
    // first box. Beside the first box it doesn't say "you can still approve": the confirmation comes first.
    const uncheckedText = !uncheckedRows.length ? t("uncheckedInListText", { count: notChecked.length })
      : t(toConfirm.length ? "uncheckedTextBesideChanges" : "uncheckedText", { count: uncheckedRows.length });
    const refusal = state.refused && (
      <div role="alert" className={cn("flex items-start gap-2 rounded-lg border p-3", AMBER_PILL)} data-testid="design-check-refused">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="min-w-0 space-y-0.5 text-[13px] leading-snug">
          <p className="font-semibold">{t("refusedTitle")}</p>
          <p>{toConfirm.length ? t("refusedText") : notChecked.length ? t("refusedUncheckedText", { count: notChecked.length }) : t("refusedSameText")}</p>
        </div>
      </div>
    );
    // The designs that look the same are counted at the bottom of the first box, or of the second when it stands alone.
    const sameLine = same > 0 && (
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-border pt-3" data-testid="design-check-same">
        <p className="text-muted-foreground">{t("same", { count: same })}</p>
        {/* After a refused approval: a design of the earlier list is among these now. */}
        {state.refused && sameIsNew && <Mark kind="fresh" />}
      </div>
    );
    announcement = toConfirm.length ? changedTitle : notChecked.length ? uncheckedTitle : state.refused ? "" : t("unchangedAnnouncement");
    body = (
      <>
        {toConfirm.length > 0 ? (
          <div className={BOX} data-testid="design-check-changed">
            {refusal}
            <BoxHead title={changedTitle}>{t(uncompared ? "uncomparedText" : "changedText", { count: toConfirm.length })}</BoxHead>
            <ul className="space-y-3">
              {toConfirm.map((design) => <ChangedRow key={design.linkUuid} design={design} submittedAt={check.submittedAt} onOpen={openLarge} busy={busy} />)}
            </ul>
            {sameLine}
          </div>
        ) : refusal}
        {notChecked.length > 0 && (
          <div className={BOX} data-testid="design-check-unchecked">
            <BoxHead title={uncheckedTitle} action={checkAgain}>{uncheckedText}</BoxHead>
            {uncheckedRows.length > 0 && (
              <ul className="space-y-3">
                {uncheckedRows.map((design) => <UncheckedRow key={design.linkUuid} design={design} submittedAt={check.submittedAt} onOpen={openLarge} busy={busy} />)}
              </ul>
            )}
            {!toConfirm.length && sameLine}
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {/* Read out to screen readers: that the check runs, then its result. The window never moves the focus for it. */}
      <p role="status" className="sr-only" data-testid="design-check-status">{announcement}</p>
      {body}
      {large && <LargePictureView target={large.target} opener={large.opener} onClose={() => setLarge(null)} />}
    </>
  );
});

/**
 * The confirmation in the footer of the approve window, left of its buttons and above them on a phone. It stays in
 * view while the list scrolls. Nothing while no design needs a confirmation.
 */
export function DesignCheckConfirm({ state, busy }: { state: DesignCheckState; busy: boolean }) {
  const t = useTranslations("designCheck");
  const id = useId();
  if (!state.check) return null;
  const { toConfirm } = designCheckParts(state.check);
  if (!toConfirm.length) return null;
  const uncompared = toConfirm.every((design) => design.result === "no_submitted_picture");
  return (
    <div className="flex min-h-9 items-center gap-2 max-sm:order-last sm:mr-auto" data-testid="design-check-confirm">
      <Checkbox id={id} checked={state.confirmed} disabled={busy} onCheckedChange={(checked) => state.setConfirmed(checked === true)} />
      <Label htmlFor={id} className="text-sm leading-5 font-medium text-foreground">
        {t(uncompared ? "confirmUncompared" : "confirm", { count: toConfirm.length })}
      </Label>
    </div>
  );
}

/**
 * A picture opened large: a second window above the approve window. The switch and the left and right arrow keys
 * change between the submitted picture and the one of now, in the same place, so a difference shows as a jump.
 * Esc closes only this view, and the focus goes back to the picture it was opened from.
 */
function LargePictureView({ target, opener, onClose }: { target: LargeTarget; opener: HTMLElement; onClose: () => void }) {
  const t = useTranslations("designCheck");
  const [side, setSide] = useState(target.side);
  const both = !!target.submitted && !!target.now;
  const shown = target[side] ?? target.now ?? target.submitted;

  function switchOnArrow(event: KeyboardEvent) {
    // The switch itself already moves with the arrow keys while it has the focus.
    if (event.defaultPrevented || !both || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "ArrowLeft") setSide("submitted");
    else if (event.key === "ArrowRight") setSide("now");
    else return;
    event.preventDefault();
  }

  const fullSize = shown && (
    <Button asChild variant="ghost" size="sm">
      <a href={shown.imageUrl} target="_blank" rel="noopener noreferrer">
        <ExternalLink aria-hidden />
        {t("large.openFullSize")}
      </a>
    </Button>
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={switchOnArrow}
        // The view has no trigger of its own, so the window would leave the focus on the page.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.focus();
        }}
        className="flex h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:h-[calc(100dvh-1rem)] max-sm:max-w-[calc(100%-1rem)] sm:max-w-[calc(100%-2rem)]"
        data-testid="design-check-large"
      >
        <Tabs value={side} onValueChange={(value) => setSide(value === "submitted" ? "submitted" : "now")} className="min-h-0 flex-1 gap-0">
          <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2.5 border-b border-border px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:px-6">
            <div className="min-w-0">
              <DialogTitle className="text-sm leading-5 font-medium wrap-anywhere">{target.title}</DialogTitle>
              <DialogDescription className="text-xs">{target.subline}</DialogDescription>
            </div>
            <TabsList loop={false} className="max-sm:order-last max-sm:col-span-2 max-sm:w-full" aria-label={t("large.switchLabel")}>
              {(["submitted", "now"] as const).map((each) => {
                const picture = target[each];
                return (
                  <TabsTrigger key={each} value={each} disabled={!picture} className="gap-1.5 px-3 data-[state=active]:border-border max-sm:flex-1" data-testid={`design-check-large-${each}`}>
                    {picture?.label ?? t(each)}
                    {picture?.time && <span className="text-xs font-normal text-muted-foreground max-sm:hidden">{picture.time}</span>}
                  </TabsTrigger>
                );
              })}
            </TabsList>
            <div className="flex items-center justify-end gap-2">
              <span className="max-sm:hidden">{fullSize}</span>
              <DialogClose asChild>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("large.close")}>
                  <X aria-hidden />
                </Button>
              </DialogClose>
            </div>
            <div className="order-last col-span-2 flex items-center justify-between gap-2 sm:hidden">
              <span className="text-xs text-muted-foreground">{shown?.line}</span>
              {fullSize}
            </div>
          </div>
          {(["submitted", "now"] as const).map((each) => target[each] && (
            <TabsContent key={each} value={each} className="flex min-h-0 flex-col items-center gap-3 bg-secondary p-4 sm:p-6">
              <div className="flex min-h-0 w-full flex-1 items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={target[each].imageUrl} alt={`${target[each].label}: ${target.title}`} className="max-h-full max-w-full border border-border object-contain" />
              </div>
              {both && <p className="shrink-0 text-xs text-muted-foreground max-sm:hidden">{t("large.arrowKeys")}</p>}
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
