"use client";

import { useRouter } from "@/hooks/use-progress-router";
import { useId, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MoreHorizontal, Send, Check, X, Archive, Trash2, Undo2, FileText, ListChecks, Network } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NoteDialogContent } from "@/components/ui/note-dialog";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useOpenQuestionRound } from "@/hooks/use-open-question-round";
import { ApprovalScope } from "@/components/approval-scope";
import { SummaryWithReviewNotice } from "@/components/review-notice";
import { useSwarmAction } from "@/components/swarm/use-swarm-button";
import type { ApprovalScopeData } from "@/lib/approval-scope";
import { useReviewNotice } from "@/hooks/use-review-notice";
import { usePendingCount } from "@/contexts/pending-count-context";
import { useDesignCheck } from "@/hooks/use-design-check";
import { DesignCheckBlock, DesignCheckConfirm, designCheckIsWide } from "@/components/design-links/design-check-block";
import { approveProposalAction, rejectProposalAction, closeProposalAction, revokeProposalAction, submitProposalAction, deleteProposalAction } from "./actions";

interface MaterializedEntities {
  tasks: { uuid: string; title: string; status: string }[];
  documents: { uuid: string; title: string }[];
}

interface ProposalActionsProps {
  proposalUuid: string;
  projectUuid: string;
  status: string;
  materializedEntities?: MaterializedEntities | null;
  // Number of the open question round at render time; null when none is open.
  openQuestionRoundNumber?: number | null;
  /** What approval will materialize (D7) — shown in the approve dialog. */
  approvalScope?: ApprovalScopeData | null;
  /** A design is linked, or was linked at submission: the approve window then checks the designs when it opens. */
  hasDesigns?: boolean;
}

export function ProposalActions({ proposalUuid, projectUuid, status, materializedEntities, openQuestionRoundNumber = null, approvalScope, hasDesigns = false }: ProposalActionsProps) {
  const t = useTranslations();
  const openRound = useOpenQuestionRound("proposal", proposalUuid, openQuestionRoundNumber);
  const submitBlockedReason = openRound === null ? null : t("questions.submitBlocked", { number: openRound });
  const submitBlockedId = useId();
  const router = useRouter();
  // Each decision below can take this proposal, or its tasks, out of the Pending list.
  const { refreshAll: refreshPending } = usePendingCount();
  const [isPending, startTransition] = useTransition();
  const [approveDialogOpen, setApproveDialogOpen] = useState(false);
  const reviewNotice = useReviewNotice("proposal", proposalUuid, approveDialogOpen);
  const designCheck = useDesignCheck(proposalUuid, approveDialogOpen, hasDesigns);
  const [approveNote, setApproveNote] = useState("");
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeReason, setCloseReason] = useState("");
  const [revokeDialogOpen, setRevokeDialogOpen] = useState(false);
  const [revokeReason, setRevokeReason] = useState("");
  const [submitDialogOpen, setSubmitDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const approveConfirmRef = useRef<HTMLButtonElement>(null);
  const rejectConfirmRef = useRef<HTMLButtonElement>(null);
  const closeConfirmRef = useRef<HTMLButtonElement>(null);
  const revokeConfirmRef = useRef<HTMLButtonElement>(null);
  const noteDialogOpen = approveDialogOpen || rejectDialogOpen || closeDialogOpen || revokeDialogOpen;

  function restoreMenuTrigger(event: Event) {
    event.preventDefault();
    menuTriggerRef.current?.focus({ preventScroll: true });
  }
  const swarm = useSwarmAction("proposal", proposalUuid, undefined, status);

  const handleSubmit = () => {
    startTransition(async () => {
      const result = await submitProposalAction(proposalUuid);
      if (result.success) {
        setSubmitDialogOpen(false);
        router.refresh();
      } else {
        toast.error("openRoundNumber" in result && result.openRoundNumber != null ? t("questions.submitBlocked", { number: result.openRoundNumber }) : result.error);
      }
    });
  };

  // Fire the approve action directly. The assignee wake target is resolved
  // entirely on the server (no cwd picker at this gate — see idea 146a7a9b).
  const runApproveWake = (note: string | undefined) => {
    startTransition(async () => {
      // What the window showed. Nothing without a list: the server then checks the designs on its own.
      const designs = designCheck.shown();
      // Without a list the call has the arguments it had before the design check.
      const result = await approveProposalAction(proposalUuid, note, ...(designs ? [designs] : []));
      if (result.success) {
        refreshPending();
        setApproveDialogOpen(false);
        setApproveNote("");
        router.refresh();
      } else if ("designCheck" in result && result.designCheck) {
        // Not approved because of its designs: the window stays open with the new list, and the note is kept.
        const listed = designCheck.refuse(result.designCheck, designs !== undefined);
        // Without a list before, no design can have changed "while the window was open": say what was refused.
        // The same when the window was closed meanwhile, where nothing shows the new list.
        if (!designs || !listed) toast.error(result.error);
      } else {
        toast.error("designCheckFailed" in result ? result.error : t("pending.actionFailed"));
      }
    });
  };

  const handleApprove = () => {
    const note = approveNote.trim() || undefined;
    runApproveWake(note);
  };

  const runRejectWake = (reason: string) => {
    startTransition(async () => {
      const result = await rejectProposalAction(proposalUuid, reason);
      if (result.success) {
        refreshPending();
        setRejectDialogOpen(false);
        setRejectReason("");
        router.refresh();
      }
    });
  };

  const handleReject = () => {
    runRejectWake(rejectReason);
  };

  const handleClose = () => {
    startTransition(async () => {
      const result = await closeProposalAction(proposalUuid, closeReason);
      if (result.success) {
        refreshPending();
        setCloseDialogOpen(false);
        setCloseReason("");
        router.refresh();
      }
    });
  };

  const handleRevoke = () => {
    startTransition(async () => {
      const result = await revokeProposalAction(proposalUuid, revokeReason.trim() || undefined);
      if (result.success) {
        refreshPending();
        setRevokeDialogOpen(false);
        setRevokeReason("");
        router.refresh();
      }
    });
  };

  const handleDelete = () => {
    startTransition(async () => {
      const result = await deleteProposalAction(proposalUuid, projectUuid);
      if (result.success) {
        setDeleteDialogOpen(false);
        router.push(`/projects/${projectUuid}/proposals`);
        router.refresh();
      }
    });
  };

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={menuTriggerRef}
            variant="outline"
            className="border-border text-foreground gap-1.5"
            disabled={isPending}
          >
            <MoreHorizontal className="h-4 w-4" />
            <span className="hidden sm:inline">{t("common.actions")}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-48"
          onCloseAutoFocus={(event) => {
            // The menu's delayed focus restore would interrupt the modal handoff.
            if (noteDialogOpen) event.preventDefault();
          }}
        >
          {status === "draft" && !submitBlockedReason && (
            <DropdownMenuItem onClick={() => setSubmitDialogOpen(true)}>
              <Send className="h-4 w-4" />
              {t("proposals.submitForReview")}
            </DropdownMenuItem>
          )}
          {status === "draft" && submitBlockedReason && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuItem
                    aria-disabled
                    aria-describedby={submitBlockedId}
                    data-testid="proposal-submit-blocked"
                    className="cursor-default text-muted-foreground focus:text-muted-foreground"
                    onSelect={(event) => event.preventDefault()}
                  >
                    <Send className="h-4 w-4" />
                    {t("proposals.submitForReview")}
                    <span id={submitBlockedId} className="sr-only">{submitBlockedReason}</span>
                  </DropdownMenuItem>
                </TooltipTrigger>
                {/* The tooltip takes the first Escape; close the menu with it. */}
                <TooltipContent side="left" className="z-[120] max-w-64" onEscapeKeyDown={() => setMenuOpen(false)}>
                  {submitBlockedReason}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
          {status === "pending" && (
            <>
              <DropdownMenuItem onClick={() => setApproveDialogOpen(true)}>
                <Check className="h-4 w-4 text-[#5A9E6F] dark:text-[#6FD19A]" />
                {t("common.approve")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setRejectDialogOpen(true)}>
                <X className="h-4 w-4 text-[#D32F2F] dark:text-[#F08078]" />
                {t("common.reject")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setCloseDialogOpen(true)}>
                <Archive className="h-4 w-4" />
                {t("proposals.closeProposal")}
              </DropdownMenuItem>
            </>
          )}
          {status === "approved" && (
            <DropdownMenuItem onClick={() => setRevokeDialogOpen(true)}>
              <Undo2 className="h-4 w-4" />
              {t("proposals.revokeProposal")}
            </DropdownMenuItem>
          )}
          {swarm.available && swarm.activeRun && (
            <>
              <DropdownMenuItem onSelect={swarm.onSelect} data-testid="proposal-use-swarm">
                <Network className="h-4 w-4" />
                {swarm.label}
              </DropdownMenuItem>
              {swarm.startAnother && status !== "closed" && (
                <DropdownMenuItem
                  disabled={!!swarm.startAnother.disabledReason}
                  onSelect={swarm.startAnother.onSelect}
                  data-testid="proposal-swarm-start-another"
                >
                  <Network className="h-4 w-4" />
                  {swarm.startAnother.label}
                </DropdownMenuItem>
              )}
            </>
          )}
          {swarm.available && !swarm.activeRun && status !== "closed" && (
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuItem
                    aria-disabled={!!swarm.disabledReason}
                    className={swarm.disabledReason ? "cursor-default text-muted-foreground focus:text-muted-foreground" : undefined}
                    onSelect={(event) => {
                      if (swarm.disabledReason) event.preventDefault();
                      else swarm.onSelect();
                    }}
                    data-testid="proposal-use-swarm"
                  >
                    <Network className="h-4 w-4" />
                    {swarm.label}
                    {swarm.disabledReason && <span className="sr-only">{swarm.disabledReason}</span>}
                  </DropdownMenuItem>
                </TooltipTrigger>
                {swarm.disabledReason && <TooltipContent side="left" className="max-w-64">{swarm.disabledReason}</TooltipContent>}
              </Tooltip>
            </TooltipProvider>
          )}
          {(status === "draft" || status === "pending" || status === "approved" || (swarm.available && status !== "closed")) && <DropdownMenuSeparator />}
          <DropdownMenuItem
            variant="destructive"
            onClick={() => setDeleteDialogOpen(true)}
          >
            <Trash2 className="h-4 w-4" />
            {t("proposals.deleteProposal")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={submitDialogOpen} onOpenChange={setSubmitDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("proposals.confirmSubmit")}</DialogTitle>
            <DialogDescription>{t("proposals.confirmSubmitDesc")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setSubmitDialogOpen(false)}
              className="border-border text-muted-foreground"
            >
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={isPending || !!submitBlockedReason}
              className="bg-primary hover:bg-[#B56A42] text-white"
            >
              {isPending ? t("common.processing") : t("proposals.submitForReview")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={approveDialogOpen} onOpenChange={setApproveDialogOpen}>
        <NoteDialogContent
          // Wide while the check lists designs with their pictures, the width of a window without designs otherwise.
          className={designCheckIsWide(designCheck) ? "sm:max-w-2xl" : "sm:max-w-md"}
          confirmRef={approveConfirmRef}
          onCloseAutoFocus={restoreMenuTrigger}
          footer={
            <>
              <DesignCheckConfirm state={designCheck} busy={isPending} />
              <Button
                variant="outline"
                onClick={() => setApproveDialogOpen(false)}
                className="border-border text-muted-foreground"
              >
                {t("common.cancel")}
              </Button>
              <Button
                ref={approveConfirmRef}
                onClick={handleApprove}
                disabled={isPending || designCheck.blocksApproval}
                className="bg-[#5A9E6F] hover:bg-[#4A8E5F] text-white"
              >
                {isPending ? t("common.processing") : t("common.approve")}
              </Button>
            </>
          }
        >
          <DialogHeader>
            <DialogTitle>{t("proposals.approveProposal")}</DialogTitle>
            <DialogDescription>{t("proposals.approveProposalDesc")}</DialogDescription>
          </DialogHeader>
          <SummaryWithReviewNotice ready notice={reviewNotice} targetType="proposal">
            {approvalScope && <ApprovalScope scope={approvalScope} />}
          </SummaryWithReviewNotice>
          <DesignCheckBlock state={designCheck} busy={isPending} />
          <Textarea
            value={approveNote}
            onChange={(e) => setApproveNote(e.target.value)}
            placeholder={t("proposals.approveNotePlaceholder")}
            className="min-h-[100px] border-border"
          />
        </NoteDialogContent>
      </Dialog>

      <Dialog open={rejectDialogOpen} onOpenChange={setRejectDialogOpen}>
        <NoteDialogContent
          className="sm:max-w-md"
          confirmRef={rejectConfirmRef}
          onCloseAutoFocus={restoreMenuTrigger}
          footer={
            <>
              <Button
                variant="outline"
                onClick={() => setRejectDialogOpen(false)}
                className="border-border text-muted-foreground"
              >
                {t("common.cancel")}
              </Button>
              <Button
                ref={rejectConfirmRef}
                onClick={handleReject}
                disabled={isPending || !rejectReason.trim()}
                className="bg-[#D32F2F] hover:bg-[#B71C1C] text-white"
              >
                {isPending ? t("common.processing") : t("common.reject")}
              </Button>
            </>
          }
        >
          <DialogHeader>
            <DialogTitle>{t("proposals.rejectProposal")}</DialogTitle>
            <DialogDescription>{t("proposals.rejectProposalDesc")}</DialogDescription>
          </DialogHeader>
          <Textarea
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder={t("proposals.rejectReasonPlaceholder")}
            className="min-h-[100px] border-border"
          />
        </NoteDialogContent>
      </Dialog>

      <Dialog open={closeDialogOpen} onOpenChange={setCloseDialogOpen}>
        <NoteDialogContent
          className="sm:max-w-md"
          confirmRef={closeConfirmRef}
          onCloseAutoFocus={restoreMenuTrigger}
          footer={
            <>
              <Button
                variant="outline"
                onClick={() => setCloseDialogOpen(false)}
                className="border-border text-muted-foreground"
              >
                {t("common.cancel")}
              </Button>
              <Button
                ref={closeConfirmRef}
                onClick={handleClose}
                disabled={isPending || !closeReason.trim()}
                className="bg-muted-foreground hover:bg-[#555555] text-white"
              >
                {isPending ? t("common.processing") : t("proposals.closeProposal")}
              </Button>
            </>
          }
        >
          <DialogHeader>
            <DialogTitle>{t("proposals.closeProposal")}</DialogTitle>
            <DialogDescription>{t("proposals.closeProposalDesc")}</DialogDescription>
          </DialogHeader>
          <Textarea
            value={closeReason}
            onChange={(e) => setCloseReason(e.target.value)}
            placeholder={t("proposals.closeReasonPlaceholder")}
            className="min-h-[100px] border-border"
          />
        </NoteDialogContent>
      </Dialog>

      <Dialog open={revokeDialogOpen} onOpenChange={setRevokeDialogOpen}>
        <NoteDialogContent
          className="sm:max-w-lg"
          confirmRef={revokeConfirmRef}
          onCloseAutoFocus={restoreMenuTrigger}
          footer={
            <>
              <Button
                variant="outline"
                onClick={() => setRevokeDialogOpen(false)}
                className="border-border text-muted-foreground"
              >
                {t("common.cancel")}
              </Button>
              <Button
                ref={revokeConfirmRef}
                onClick={handleRevoke}
                disabled={isPending}
                className="bg-[#D32F2F] hover:bg-[#B71C1C] text-white"
              >
                {isPending ? t("common.processing") : t("proposals.revokeProposal")}
              </Button>
            </>
          }
        >
          <DialogHeader>
            <DialogTitle>{t("proposals.revokeProposal")}</DialogTitle>
            <DialogDescription>{t("proposals.revokeProposalDesc")}</DialogDescription>
          </DialogHeader>
          {materializedEntities && (materializedEntities.tasks.length > 0 || materializedEntities.documents.length > 0) && (
            <div className="space-y-3 rounded-lg border border-[#FFCDD2] dark:border-[#3a181c] bg-[#FFF5F5] dark:bg-[#33191b] p-3">
              {materializedEntities.tasks.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#D32F2F] dark:text-[#F08078] mb-1.5">
                    <ListChecks className="h-3.5 w-3.5" />
                    {t("proposals.revokeTasksToClose", { count: materializedEntities.tasks.length })}
                  </div>
                  <ul className="space-y-1 pl-5">
                    {materializedEntities.tasks.map((task) => (
                      <li key={task.uuid} className="text-xs text-muted-foreground">
                        {task.title}
                        <span className="ml-1.5 text-[10px] text-muted-foreground">({task.status})</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {materializedEntities.documents.length > 0 && (
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#D32F2F] dark:text-[#F08078] mb-1.5">
                    <FileText className="h-3.5 w-3.5" />
                    {t("proposals.revokeDocsToDelete", { count: materializedEntities.documents.length })}
                  </div>
                  <ul className="space-y-1 pl-5">
                    {materializedEntities.documents.map((doc) => (
                      <li key={doc.uuid} className="text-xs text-muted-foreground">
                        {doc.title}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          <Textarea
            value={revokeReason}
            onChange={(e) => setRevokeReason(e.target.value)}
            placeholder={t("proposals.revokeReasonPlaceholder")}
            className="min-h-[100px] border-border"
          />
        </NoteDialogContent>
      </Dialog>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("proposals.deleteProposal")}</DialogTitle>
            <DialogDescription>{t("proposals.deleteProposalDesc")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setDeleteDialogOpen(false)}
              className="border-border text-muted-foreground"
            >
              {t("common.cancel")}
            </Button>
            <Button
              onClick={handleDelete}
              disabled={isPending}
              className="bg-[#D32F2F] hover:bg-[#B71C1C] text-white"
            >
              {isPending ? t("common.processing") : t("common.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
