import { describe, expect, it } from "vitest";
import { selectPixelViewMode, type PixelFallbackReason } from "@/lib/pixel-view-mode";

describe("selectPixelViewMode", () => {
  it("is isometric by default", () => {
    expect(selectPixelViewMode(false, null)).toBe("iso");
  });

  it("is flat when the user turned on Flat 2D", () => {
    expect(selectPixelViewMode(true, null)).toBe("flat");
  });

  it.each<PixelFallbackReason>(["canvas", "sprites", "render"])("is flat on an automatic %s fallback, whatever the setting", (reason) => {
    expect(selectPixelViewMode(false, reason)).toBe("flat");
    expect(selectPixelViewMode(true, reason)).toBe("flat");
  });
});
