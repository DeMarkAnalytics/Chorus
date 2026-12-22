import { describe, expect, it } from "vitest";
import { clipGraphemes } from "@/lib/iso/assets/text";

describe("clipGraphemes", () => {
  it("leaves short text alone", () => {
    expect(clipGraphemes("Homer", 14)).toBe("Homer");
  });

  it("cuts long text at the limit", () => {
    expect(clipGraphemes("abcdefghij", 4)).toBe("abcd");
  });

  it("never splits a surrogate pair or a ZWJ sequence", () => {
    const family = "👨‍👩‍👧";
    expect(clipGraphemes(`${family}${family}${family}`, 2)).toBe(`${family}${family}`);
    expect(clipGraphemes("😀😀😀", 2)).toBe("😀😀");
  });
});
