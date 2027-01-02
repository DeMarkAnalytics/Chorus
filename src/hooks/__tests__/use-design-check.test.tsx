// @vitest-environment jsdom
//
// The design check of an approve window: when it asks, what it holds, and what an approval sends.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckedDesign, DesignCheck } from "@/services/design-plugins/design-check.service";

const mocks = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("@/components/design-links/api", () => ({ designApi: { check: mocks.check } }));

import { DESIGN_CHECK_SLOW_MS, useDesignCheck } from "../use-design-check";

const PROPOSAL = "00000000-0000-4000-8000-0000000000cc";

function design(linkUuid: string, result: CheckedDesign["result"], snapshotUuid: string | null = `${linkUuid}-now`): CheckedDesign {
  return {
    linkUuid, title: linkUuid, kind: "frame", providerName: "Tool", result, checked: true, failure: null, submitted: null,
    current: snapshotUuid ? { snapshotUuid, imageUrl: `/api/design/snapshots/${snapshotUuid}/image`, savedAt: null } : null,
  };
}
const check = (...designs: CheckedDesign[]): DesignCheck => ({
  needsConfirmation: designs.some((one) => !["same", "unchecked"].includes(one.result)), submittedAt: "2026-12-31T10:05:00.000Z", designs,
});

/** A request that the test answers when it wants. */
function pending() {
  let resolve!: (found: DesignCheck) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<DesignCheck>((yes, no) => { resolve = yes; reject = no; });
  mocks.check.mockReturnValueOnce(promise);
  return {
    answer: (found: DesignCheck) => act(async () => { resolve(found); await promise; }),
    fail: () => act(async () => { reject(new Error("offline")); await promise.catch(() => {}); }),
  };
}

const open = (props: { open: boolean; hasDesigns: boolean } = { open: true, hasDesigns: true }) =>
  renderHook((now) => useDesignCheck(PROPOSAL, now.open, now.hasDesigns), { initialProps: props });

/** The same, and what every render showed: "checking", or the first design of its list. */
function openRecorded() {
  const drawn: string[] = [];
  const hook = renderHook((now) => {
    const state = useDesignCheck(PROPOSAL, now.open, now.hasDesigns);
    if (now.open) drawn.push(state.check ? `list of ${state.check.designs[0]?.linkUuid}` : state.status);
    return state;
  }, { initialProps: { open: true, hasDesigns: true } });
  return { ...hook, drawn };
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.check.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("useDesignCheck", () => {
  it("a proposal without designs is not checked, and nothing stands in the way of Approve", () => {
    const { result } = open({ open: true, hasDesigns: false });
    expect(mocks.check).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ status: "off", check: null, blocksApproval: false, slow: false, refused: false });
    expect(result.current.shown()).toBeUndefined();
  });

  it("a closed window is not checked", () => {
    const { result } = open({ open: false, hasDesigns: true });
    expect(mocks.check).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ status: "off", blocksApproval: false });
  });

  it("is checking in the very render that opens the window, so Approve is off before the window sets the focus", () => {
    pending();
    const seen: string[] = [];
    const { rerender } = renderHook((now: { open: boolean }) => {
      const state = useDesignCheck(PROPOSAL, now.open, true);
      seen.push(`${now.open ? "open" : "closed"}:${state.status}:${state.blocksApproval}`);
      return state;
    }, { initialProps: { open: false } });
    rerender({ open: true });
    expect(seen[0]).toBe("closed:off:false");
    // No render of the open window without the block.
    expect(seen.filter((one) => one.startsWith("open:"))).not.toContain("open:off:false");
    expect(seen.find((one) => one.startsWith("open:"))).toBe("open:checking:true");
    expect(mocks.check).toHaveBeenCalledExactlyOnceWith(PROPOSAL);
  });

  it("no change: the list is held, nothing blocks, and the approval names the designs it was shown", async () => {
    const request = pending();
    const { result } = open();
    await request.answer(check(design("a", "same"), design("b", "same", null)));
    expect(result.current).toMatchObject({ status: "ready", blocksApproval: false, refused: false, confirmed: false });
    expect(result.current.shown()).toEqual({
      seen: [{ linkUuid: "a", snapshotUuid: "a-now", result: "same" }, { linkUuid: "b", snapshotUuid: null, result: "same" }],
      confirmed: false,
    });
  });

  it("a change blocks Approve until the confirmation, which the approval sends", async () => {
    const request = pending();
    const { result } = open();
    await request.answer(check(design("a", "changed"), design("b", "same")));
    expect(result.current.blocksApproval).toBe(true);
    act(() => result.current.setConfirmed(true));
    expect(result.current).toMatchObject({ blocksApproval: false, confirmed: true });
    expect(result.current.shown()).toMatchObject({ confirmed: true, seen: [{ linkUuid: "a", result: "changed" }, { linkUuid: "b", result: "same" }] });
    act(() => result.current.setConfirmed(false));
    expect(result.current.blocksApproval).toBe(true);
  });

  it("designs that were only not checked do not block Approve", async () => {
    const request = pending();
    const { result } = open();
    await request.answer(check({ ...design("a", "unchecked"), checked: false, failure: "timeout" }));
    expect(result.current).toMatchObject({ status: "ready", blocksApproval: false });
  });

  it("says after 5 seconds that the check is slow, and not after the answer came", async () => {
    const request = pending();
    const { result } = open();
    act(() => { vi.advanceTimersByTime(DESIGN_CHECK_SLOW_MS - 1); });
    expect(result.current).toMatchObject({ status: "checking", slow: false });
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current).toMatchObject({ status: "checking", slow: true, blocksApproval: true });
    await request.answer(check(design("a", "same")));
    expect(result.current).toMatchObject({ status: "ready", slow: false });

    // A quick answer: the timer is gone with it.
    const again = pending();
    act(() => result.current.checkAgain());
    await again.answer(check(design("a", "same")));
    act(() => { vi.advanceTimersByTime(DESIGN_CHECK_SLOW_MS * 2); });
    expect(result.current.slow).toBe(false);
  });

  it("a failed request gives no list: Approve works, and the approval names no designs", async () => {
    const request = pending();
    const { result } = open();
    await request.fail();
    expect(result.current).toMatchObject({ status: "failed", check: null, blocksApproval: false, slow: false });
    expect(result.current.shown()).toBeUndefined();
  });

  it("Check again: checking at once, the new result replaces the old one and clears the confirmation", async () => {
    const first = pending();
    const { result } = open();
    await first.answer(check(design("a", "changed")));
    act(() => result.current.setConfirmed(true));

    const second = pending();
    act(() => result.current.checkAgain());
    expect(result.current).toMatchObject({ status: "checking", check: null, blocksApproval: true, confirmed: false });
    expect(result.current.shown()).toBeUndefined();
    await second.answer(check(design("a", "changed"), design("c", "added")));
    expect(result.current).toMatchObject({ status: "ready", confirmed: false, blocksApproval: true });
    expect(result.current.check!.designs.map((one) => one.linkUuid)).toEqual(["a", "c"]);

    // And once more after a failure, which can fail again.
    const third = pending();
    act(() => result.current.checkAgain());
    await third.fail();
    expect(result.current.status).toBe("failed");
    const fourth = pending();
    act(() => result.current.checkAgain());
    expect(result.current.status).toBe("checking");
    await fourth.answer(check(design("a", "same")));
    expect(result.current).toMatchObject({ status: "ready", blocksApproval: false });
    expect(mocks.check).toHaveBeenCalledTimes(4);
  });

  it("an answer that is overtaken by Check again is dropped", async () => {
    const first = pending();
    const { result } = open();
    const second = pending();
    act(() => result.current.checkAgain());
    await first.answer(check(design("old", "changed")));
    expect(result.current.status).toBe("checking");
    await second.answer(check(design("new", "same")));
    expect(result.current.check!.designs[0].linkUuid).toBe("new");
  });

  it("closing drops a late answer and the slow line, and the next opening checks again", async () => {
    const first = pending();
    const { result, rerender } = open();
    act(() => { vi.advanceTimersByTime(DESIGN_CHECK_SLOW_MS); });
    rerender({ open: false, hasDesigns: true });
    expect(result.current).toMatchObject({ status: "off", slow: false, blocksApproval: false });
    await first.answer(check(design("late", "changed")));
    expect(result.current).toMatchObject({ status: "off", check: null });

    const second = pending();
    rerender({ open: true, hasDesigns: true });
    expect(result.current).toMatchObject({ status: "checking", slow: false, check: null });
    await second.answer(check(design("fresh", "same")));
    expect(result.current.check!.designs[0].linkUuid).toBe("fresh");
    expect(mocks.check).toHaveBeenCalledTimes(2);
  });

  it("closing forgets the list and the confirmation", async () => {
    const first = pending();
    const { result, rerender } = open();
    await first.answer(check(design("a", "changed")));
    act(() => result.current.setConfirmed(true));
    rerender({ open: false, hasDesigns: true });
    expect(result.current).toMatchObject({ status: "off", check: null, confirmed: false });
    expect(result.current.shown()).toBeUndefined();
  });

  it("no render of the next opening shows the list of a late answer", async () => {
    const first = pending();
    const { rerender, drawn } = openRecorded();
    rerender({ open: false, hasDesigns: true });
    await first.answer(check(design("late", "changed")));

    drawn.length = 0;
    const second = pending();
    rerender({ open: true, hasDesigns: true });
    expect(drawn.length).toBeGreaterThan(0);
    expect(new Set(drawn)).toEqual(new Set(["checking"]));
    await second.answer(check(design("fresh", "same")));
    expect(drawn.at(-1)).toBe("list of fresh");
  });

  it("a window that is gone stops the timer of the second line, and a late answer logs no error", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = pending();
    const { unmount } = open();
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await first.answer(check(design("a", "changed")));
    expect(vi.getTimerCount()).toBe(0);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  describe("a refused approval", () => {
    it("that had named its designs: the new list is marked as refused and the confirmation is cleared", async () => {
      const first = pending();
      const { result } = open();
      await first.answer(check(design("a", "changed")));
      act(() => result.current.setConfirmed(true));

      const again = check({ ...design("a", "changed", "a-newer"), changedSinceShown: true }, { ...design("b", "same"), changedSinceShown: false });
      let listed = false;
      act(() => { listed = result.current.refuse(again, true); });
      expect(listed).toBe(true);
      expect(result.current).toMatchObject({ status: "ready", refused: true, confirmed: false, blocksApproval: true, check: again });
      expect(result.current.shown()!.seen[0]).toEqual({ linkUuid: "a", snapshotUuid: "a-newer", result: "changed" });

      // The next check by hand is an ordinary list again.
      const second = pending();
      act(() => result.current.checkAgain());
      await second.answer(check(design("a", "changed", "a-newer")));
      expect(result.current.refused).toBe(false);
    });

    it("for a window that was closed meanwhile: says so, keeps no list, and the next opening starts with its own check", async () => {
      const first = pending();
      const { result, rerender, drawn } = openRecorded();
      await first.answer(check(design("a", "changed")));
      rerender({ open: false, hasDesigns: true });

      let listed = true;
      act(() => { listed = result.current.refuse(check(design("a", "changed", "a-newer")), true); });
      expect(listed).toBe(false);
      expect(result.current).toMatchObject({ status: "off", check: null, refused: false });

      drawn.length = 0;
      const second = pending();
      rerender({ open: true, hasDesigns: true });
      expect(new Set(drawn)).toEqual(new Set(["checking"]));
      await second.answer(check(design("a", "same")));
      expect(result.current).toMatchObject({ status: "ready", refused: false, blocksApproval: false });
    });

    it("with nothing left to confirm stays refused and lets Approve work", async () => {
      const first = pending();
      const { result } = open();
      await first.answer(check(design("a", "changed")));
      act(() => result.current.refuse(check({ ...design("a", "same"), changedSinceShown: true }), true));
      expect(result.current).toMatchObject({ refused: true, blocksApproval: false });
    });

    it("after a failed check had named no designs: the list is taken, but not as a change since the approver looked", async () => {
      const first = pending();
      const { result } = open();
      await first.fail();
      act(() => result.current.refuse(check(design("a", "changed")), false));
      expect(result.current).toMatchObject({ status: "ready", refused: false, confirmed: false, blocksApproval: true });
      expect(result.current.shown()!.seen).toHaveLength(1);
    });

    it("takes the list for a proposal that had no designs when the page was read, and Check again works there too", async () => {
      const { result } = open({ open: true, hasDesigns: false });
      act(() => result.current.refuse(check(design("a", "added")), false));
      expect(result.current).toMatchObject({ status: "ready", blocksApproval: true });
      const second = pending();
      act(() => result.current.checkAgain());
      expect(result.current).toMatchObject({ status: "checking", blocksApproval: true });
      await second.answer(check(design("a", "added")));
      expect(result.current.status).toBe("ready");
    });

    it("drops the answer of a check that was still running, and its slow line", async () => {
      const first = pending();
      const { result } = open();
      const refusal = check(design("a", "changed"));
      act(() => result.current.refuse(refusal, true));
      act(() => { vi.advanceTimersByTime(DESIGN_CHECK_SLOW_MS); });
      await first.answer(check(design("late", "same")));
      expect(result.current).toMatchObject({ status: "ready", slow: false, check: refusal });
    });
  });
});
