// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCombinedCalls } from "../use-combined-calls";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("useCombinedCalls", () => {
  it("runs once for calls that arrive during one wait, when the wait that the first call started ends", () => {
    const run = vi.fn();
    const { result } = renderHook(() => useCombinedCalls(run, 1000));
    result.current();
    vi.advanceTimersByTime(600);
    result.current();
    vi.advanceTimersByTime(399);
    result.current();
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("starts a new wait for a call after the run, also for one made inside the run", () => {
    const calls: number[] = [];
    let again: () => void = () => {};
    const { result } = renderHook(() => useCombinedCalls(() => {
      calls.push(Date.now());
      if (calls.length === 1) again();
    }, 1000));
    again = result.current;
    const start = Date.now();
    result.current();
    vi.advanceTimersByTime(3000);
    expect(calls.map((at) => at - start)).toEqual([1000, 2000]);
  });

  it("runs the newest function, and keeps the same caller between renders", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(({ run }) => useCombinedCalls(run, 1000), { initialProps: { run: first } });
    const caller = result.current;
    caller();
    rerender({ run: second });
    expect(result.current).toBe(caller);
    vi.advanceTimersByTime(1000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("runs nothing after the component is gone", () => {
    const run = vi.fn();
    const { result, unmount } = renderHook(() => useCombinedCalls(run, 1000));
    result.current();
    unmount();
    vi.advanceTimersByTime(5000);
    expect(run).not.toHaveBeenCalled();
  });
});
