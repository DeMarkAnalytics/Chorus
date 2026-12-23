// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { PIXEL_VIEW_SIZE_KEY, readPixelViewSize, writePixelViewSize } from "@/lib/pixel-view-size";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("readPixelViewSize", () => {
  it("is normal when nothing is stored", () => {
    expect(readPixelViewSize()).toBe("normal");
  });

  it("returns the stored size", () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    expect(readPixelViewSize()).toBe("full");
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "normal");
    expect(readPixelViewSize()).toBe("normal");
  });

  it("treats an unknown value as normal", () => {
    for (const value of ["", "FULL", "true", "maximized", "{}"]) {
      window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, value);
      expect(readPixelViewSize()).toBe("normal");
    }
  });

  it("is normal when storage cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(readPixelViewSize()).toBe("normal");
  });

  it("is normal on the server, where there is no window", () => {
    vi.stubGlobal("window", undefined);
    expect(readPixelViewSize()).toBe("normal");
  });
});

describe("writePixelViewSize", () => {
  it("stores the size under the one key", () => {
    writePixelViewSize("full");
    expect(window.localStorage.getItem(PIXEL_VIEW_SIZE_KEY)).toBe("full");
    writePixelViewSize("normal");
    expect(window.localStorage.getItem(PIXEL_VIEW_SIZE_KEY)).toBe("normal");
    expect(PIXEL_VIEW_SIZE_KEY).toBe("chorus-pixel-view-size");
  });

  it("does not throw when storage refuses the write", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => writePixelViewSize("full")).not.toThrow();
  });

  it("does nothing on the server", () => {
    const stored = window.localStorage;
    vi.stubGlobal("window", undefined);
    expect(() => writePixelViewSize("full")).not.toThrow();
    expect(stored.getItem(PIXEL_VIEW_SIZE_KEY)).toBeNull();
  });
});
