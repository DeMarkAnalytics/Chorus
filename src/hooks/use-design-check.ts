"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { designApi } from "@/components/design-links/api";
import type { DesignCheck, DesignCheckSummary, ShownDesigns } from "@/services/design-plugins/design-check.service";

/**
 * After this long the window says that new pictures are drawn. The quick part of a check, the question for the saved
 * versions, ends within 5 seconds on the server (`designCheckLimits.revisionMs`).
 */
export const DESIGN_CHECK_SLOW_MS = 5_000;

export type DesignCheckStatus =
  /** Nothing to show: the window is closed, or the proposal has no designs. */
  | "off"
  | "checking"
  /** The request for the check failed, so there is no list. The server checks on the click on Approve. */
  | "failed"
  | "ready";

export interface DesignCheckState {
  status: DesignCheckStatus;
  /** Checking for 5 seconds or longer. */
  slow: boolean;
  /** The list of the newest check, or of a refused approval. Null without a list. */
  check: DesignCheck | null;
  /** The list came with a refused approval that had named the designs shown before. */
  refused: boolean;
  confirmed: boolean;
  setConfirmed: (confirmed: boolean) => void;
  /** Approve can't be used: the check runs, or a design needs the confirmation. */
  blocksApproval: boolean;
  /** Runs the check once more. The new result replaces the list and clears the confirmation. */
  checkAgain: () => void;
  /** What an approval sends: the designs of the list and the confirmation. Undefined without a list. */
  shown: () => ShownDesigns | undefined;
  /**
   * Takes the check of a refused approval as the new list and clears the confirmation. `named` says whether that
   * approval had sent a list: only then can the designs have changed since the approver looked. False when the
   * window was closed meanwhile: nothing shows the list then, and the caller says what was refused.
   */
  refuse: (check: DesignCheck | DesignCheckSummary, named: boolean) => boolean;
}

type Result = { kind: "failed" } | { kind: "ready"; check: DesignCheck; refused: boolean };

interface Held { checking: boolean; result: Result | null; confirmed: boolean; slow: boolean }

const NOTHING: Held = { checking: false, result: null, confirmed: false, slow: false };
const CHECKING: Held = { ...NOTHING, checking: true };

/**
 * The design check of an approve window. It runs when the window opens, for a proposal with designs, and keeps
 * what the approver was shown, so the approval can name it.
 */
export function useDesignCheck(proposalUuid: string, open: boolean, hasDesigns: boolean): DesignCheckState {
  const [held, setHeld] = useState<Held>(NOTHING);
  // Counts the requests and the closings: an answer is used only while its number is still the newest.
  const run = useRef(0);
  // Whether the window is open now, for an answer that arrives after a render.
  const isOpen = useRef(false);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const start = useCallback(() => {
    const mine = ++run.current;
    clearTimeout(slowTimer.current);
    setHeld(CHECKING);
    slowTimer.current = setTimeout(() => {
      if (run.current === mine) setHeld((now) => ({ ...now, slow: true }));
    }, DESIGN_CHECK_SLOW_MS);
    const end = (result: Result) => {
      if (run.current !== mine) return;
      clearTimeout(slowTimer.current);
      setHeld({ ...NOTHING, result });
    };
    designApi.check(proposalUuid).then(
      (check) => end({ kind: "ready", check, refused: false }),
      () => end({ kind: "failed" }),
    );
  }, [proposalUuid]);

  useEffect(() => {
    if (!open) return;
    isOpen.current = true;
    if (hasDesigns) start();
    return () => {
      // Closing the window drops a late answer.
      isOpen.current = false;
      run.current += 1;
      clearTimeout(slowTimer.current);
      setHeld(NOTHING);
    };
  }, [open, hasDesigns, start]);

  const refuse = useCallback((check: DesignCheck | DesignCheckSummary, named: boolean) => {
    // A closed window keeps no list: the next opening starts with its own check.
    if (!isOpen.current) return false;
    run.current += 1;
    clearTimeout(slowTimer.current);
    // An approver has design:read, so the refusal carries the pictures: the full list, not the summary.
    setHeld({ ...NOTHING, result: { kind: "ready", check: check as DesignCheck, refused: named } });
    return true;
  }, []);

  const setConfirmed = useCallback((confirmed: boolean) => setHeld((now) => ({ ...now, confirmed })), []);

  return useMemo(() => {
    const { checking, result, confirmed, slow } = held;
    const check = result?.kind === "ready" ? result.check : null;
    // Before its first answer an open window of a proposal with designs is checking, also in the render that opens
    // it: the window decides then where the focus goes, and Approve must already be off.
    const status: DesignCheckStatus = !open ? "off" : checking ? "checking" : result ? result.kind : hasDesigns ? "checking" : "off";
    return {
      status,
      slow: status === "checking" && slow,
      check: status === "ready" ? check : null,
      refused: status === "ready" && result?.kind === "ready" && result.refused,
      confirmed,
      setConfirmed,
      blocksApproval: status === "checking" || (status === "ready" && !!check?.needsConfirmation && !confirmed),
      checkAgain: start,
      shown: () => status === "ready" && check ? {
        seen: check.designs.map((design) => ({
          linkUuid: design.linkUuid, snapshotUuid: design.current?.snapshotUuid ?? null, result: design.result,
        })),
        confirmed,
      } : undefined,
      refuse,
    };
  }, [held, open, hasDesigns, start, refuse, setConfirmed]);
}
