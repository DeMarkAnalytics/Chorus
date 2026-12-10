// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ get: vi.fn(), onEvent: null as null | (() => void) }));
vi.mock("@/app/(dashboard)/projects/[uuid]/questions/question-round-actions", () => ({ getQuestionRoundsAction: mocks.get }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: (_t: string, _u: string, cb: () => void) => { mocks.onEvent = cb; },
}));

import { useOpenQuestionRound } from "../use-open-question-round";

const open = (n: number) => ({ success: true, data: { rounds: [{ uuid: "r", roundNumber: n }], open: true, pendingRoundUuid: "r" } });

beforeEach(() => vi.clearAllMocks());

describe("useOpenQuestionRound", () => {
  it("reads the new server seed in the same render after a soft navigation", () => {
    const { result, rerender } = renderHook(({ uuid, initial }) => useOpenQuestionRound("proposal", uuid, initial), {
      initialProps: { uuid: "p1", initial: null as number | null },
    });
    expect(result.current).toBeNull();
    rerender({ uuid: "p2", initial: 3 });
    expect(result.current).toBe(3);
  });

  it("ignores a response for the previous target", async () => {
    let finish: (v: unknown) => void = () => {};
    mocks.get.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const { result, rerender } = renderHook(({ uuid, initial }) => useOpenQuestionRound("proposal", uuid, initial), {
      initialProps: { uuid: "p1", initial: null as number | null },
    });
    act(() => mocks.onEvent!());
    rerender({ uuid: "p2", initial: null });
    await act(async () => finish(open(5)));
    expect(result.current).toBeNull();
  });
});
