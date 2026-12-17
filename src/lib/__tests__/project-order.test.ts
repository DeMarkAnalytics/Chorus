import { describe, expect, it } from "vitest";
import { compareProjectsInGroup } from "@/lib/project-order";

type Row = { uuid: string; sortOrder: number | null; updatedAt: string };
const rows = (...r: [string, number | null, string][]): Row[] => r.map(([uuid, sortOrder, updatedAt]) => ({ uuid, sortOrder, updatedAt }));
const sorted = (list: Row[]) => [...list].sort(compareProjectsInGroup).map((r) => r.uuid);

describe("compareProjectsInGroup", () => {
  it("puts unpositioned projects first, newest first, then positioned ones by sortOrder", () => {
    expect(sorted(rows(["p1", 1, "2026-01-05"], ["n-old", null, "2026-01-01"], ["p0", 0, "2026-01-09"], ["n-new", null, "2026-01-03"])))
      .toEqual(["n-new", "n-old", "p0", "p1"]);
  });
  it("orders equal sortOrder by recency and keeps the input order on a full tie", () => {
    expect(sorted(rows(["x", 2, "2026-01-01"], ["y", 2, "2026-01-02"]))).toEqual(["y", "x"]);
    expect(sorted(rows(["first", null, "2026-01-01"], ["second", null, "2026-01-01"]))).toEqual(["first", "second"]);
  });
  it("accepts Date values", () => {
    expect(compareProjectsInGroup({ sortOrder: null, updatedAt: new Date("2026-01-02") }, { sortOrder: null, updatedAt: "2026-01-01" })).toBeLessThan(0);
  });
});
