import { describe, expect, it } from "vitest";
import { approvedDesignCounts } from "../design-check-counts";

describe("approvedDesignCounts", () => {
  it("adds up the results that needed a confirmation, and keeps the unchecked ones apart", () => {
    expect(approvedDesignCounts({ designCheck: { changed: 2, added: 1, removed: 1, missing: 1, no_submitted_picture: 1, unchecked: 3, same: 9 } }))
      .toEqual({ changed: 6, unchecked: 3 });
    expect(approvedDesignCounts({ reviewNote: "ok", designCheck: { unchecked: 1 } })).toEqual({ changed: 0, unchecked: 1 });
    expect(approvedDesignCounts({ designCheck: { changed: 1 } })).toEqual({ changed: 1, unchecked: 0 });
  });

  it("is null when the approval stored no counts, or none of a change", () => {
    for (const value of [null, undefined, "text", 5, {}, { designCheck: null }, { designCheck: "changed" }, { designCheck: {} }, { designCheck: { same: 4 } }, { designCheck: { changed: 0, unchecked: 0 } }]) {
      expect(approvedDesignCounts(value)).toBeNull();
    }
  });

  it("counts only finite numbers above zero, and cuts a fraction off", () => {
    expect(approvedDesignCounts({ designCheck: { changed: "3", added: -2, removed: Number.NaN, missing: Infinity, unchecked: 2.9 } })).toEqual({ changed: 0, unchecked: 2 });
    expect(approvedDesignCounts({ designCheck: { changed: null, added: [1], unchecked: true } })).toBeNull();
  });
});
