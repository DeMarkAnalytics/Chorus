// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useReplyOrder } from "@/hooks/use-reply-order";

const setup = (key = "a") => renderHook((props: { key: string }) => useReplyOrder(props.key), { initialProps: { key } });

describe("useReplyOrder", () => {
  it("accepts replies in order and refuses one older than the last accepted", () => {
    const { result } = setup();
    const [first, second, third] = [result.current.start(), result.current.start(), result.current.start()];
    expect(result.current.accept(second)).toBe(true);
    expect(result.current.accept(first)).toBe(false);
    expect(result.current.accept(third)).toBe(true);
  });

  it("does not let a newer request that never came back block an older reply", () => {
    const { result } = setup();
    const first = result.current.start();
    result.current.start();
    expect(result.current.accept(first)).toBe(true);
  });

  it("refuses every request that was running when the list changed, and accepts the next one", () => {
    const { result } = setup();
    const running = result.current.start();
    result.current.outdateRunning();
    expect(result.current.accept(running)).toBe(false);
    expect(result.current.accept(result.current.start())).toBe(true);
  });

  it("refuses a reply for a key the person has left, and still counts it when they come back", () => {
    const { result, rerender } = setup();
    const onA = result.current;
    const [old, late] = [onA.start(), onA.start()];
    rerender({ key: "b" });
    expect(onA.isShown()).toBe(false);
    expect(onA.accept(late)).toBe(false);
    expect(result.current.accept(result.current.start())).toBe(true);
    rerender({ key: "a" });
    expect(result.current.isShown()).toBe(true);
    expect(result.current.accept(old)).toBe(false);
  });

  it("stays the same object while the key does, so effects that use it do not run again", () => {
    const { result, rerender } = setup();
    const before = result.current;
    rerender({ key: "a" });
    expect(result.current).toBe(before);
  });
});
