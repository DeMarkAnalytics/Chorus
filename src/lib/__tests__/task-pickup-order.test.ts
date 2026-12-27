import { describe, expect, it } from "vitest";
import { comparePickupOrder, type PickupOrderKey } from "../task-pickup-order";

const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const key = (uuid: string, overrides: Partial<PickupOrderKey> = {}): PickupOrderKey => ({
  uuid, priority: "medium", assignedAt: day(1), createdAt: day(1), queued: false, ...overrides,
});
const order = (...keys: PickupOrderKey[]) => [...keys].sort(comparePickupOrder).map((k) => k.uuid);

describe("comparePickupOrder", () => {
  it("puts a queued task before any priority", () => {
    expect(order(key("high", { priority: "high" }), key("queued", { priority: "low", assignedAt: day(9), queued: true })))
      .toEqual(["queued", "high"]);
  });

  it("orders high, medium, low, then unknown priorities, before the assignment time", () => {
    expect(order(
      key("unknown", { priority: "urgent", assignedAt: day(1) }),
      key("low", { priority: "low", assignedAt: day(2) }),
      key("medium", { priority: "medium", assignedAt: day(3) }),
      key("high", { priority: "high", assignedAt: day(4) }),
    )).toEqual(["high", "medium", "low", "unknown"]);
  });

  it("puts the task assigned first before one created earlier, and a missing date last", () => {
    expect(order(
      key("never", { assignedAt: null, createdAt: day(1) }),
      key("later", { assignedAt: day(3), createdAt: day(1) }),
      key("first", { assignedAt: day(2), createdAt: day(5) }),
    )).toEqual(["first", "later", "never"]);
  });

  it("applies the same steps among queued tasks", () => {
    expect(order(
      key("low", { queued: true, priority: "low" }),
      key("late", { queued: true, priority: "high", assignedAt: day(2) }),
      key("early", { queued: true, priority: "high" }),
    )).toEqual(["early", "late", "low"]);
  });

  it("breaks ties by creation time, then UUID, whatever the input order", () => {
    const keys = [
      key("a", { assignedAt: null, createdAt: day(2) }),
      key("b", { assignedAt: null }),
      key("c", { assignedAt: null }),
    ];
    expect(order(...keys)).toEqual(["b", "c", "a"]);
    expect(order(...keys.reverse())).toEqual(["b", "c", "a"]);
    expect(comparePickupOrder(key("same"), key("same"))).toBe(0);
  });
});
