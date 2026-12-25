import { describe, expect, it } from "vitest";
import { totalTaskStoryPoints } from "../task-story-points";

const tasks = (...points: (number | null | undefined)[]) => points.map((storyPoints) => ({ storyPoints }));

describe("totalTaskStoryPoints", () => {
  it.each<[string, (number | null | undefined)[], number]>([
    ["0.1 + 0.2", [0.1, 0.2], 0.3],
    ["0.1 ten times", Array(10).fill(0.1), 1],
    ["0.7 + 0.1", [0.7, 0.1], 0.8],
    ["a large total with a fraction", [1000, 1000, 0.1, 0.2], 2000.3],
    ["halves and quarters", [0.5, 1, 2.25], 3.75],
    ["small fractions", [0.001, 0.002], 0.003],
    ["whole numbers", [3, 5, 8], 16],
    ["one task", [0.1], 0.1],
    ["no tasks", [], 0],
    ["tasks without story points", [null, undefined, 0, 2], 2],
  ])("adds %s without floating-point digits", (_name, points, total) => {
    expect(totalTaskStoryPoints(tasks(...points))).toBe(total);
  });

  it("differs from the plain sum, which is what the board showed", () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(String(totalTaskStoryPoints(tasks(0.1, 0.2)))).toBe("0.3");
  });
});
