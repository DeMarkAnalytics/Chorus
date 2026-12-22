// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const pref = vi.hoisted(() => ({ flat2d: false, loaded: true, loadFailed: false, saving: false, setFlat2d: vi.fn() }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("@/contexts/pixel-view-preference-context", () => ({ usePixelViewPreference: () => pref }));

import { PixelViewSettings } from "@/components/pixel-view-settings";

beforeEach(() => {
  Object.assign(pref, { flat2d: false, loaded: true, loadFailed: false, saving: false, setFlat2d: vi.fn().mockResolvedValue(true) });
});
afterEach(cleanup);

describe("PixelViewSettings", () => {
  it("shows an unchecked Flat 2D switch by default (isometric)", () => {
    render(<PixelViewSettings />);
    const toggle = screen.getByRole("switch", { name: "label" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("saves the new value and reports it", async () => {
    render(<PixelViewSettings />);
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "label" })));
    expect(pref.setFlat2d).toHaveBeenCalledWith(true);
    expect(screen.getByRole("status").textContent).toBe("saved");
  });

  it("reports a failed save", async () => {
    pref.setFlat2d.mockResolvedValue(false);
    render(<PixelViewSettings />);
    await act(async () => fireEvent.click(screen.getByRole("switch", { name: "label" })));
    expect(screen.getByRole("status").textContent).toBe("failed");
  });

  it("is disabled while loading and explains a failed load", () => {
    pref.loaded = false;
    const { rerender } = render(<PixelViewSettings />);
    expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("loading");
    pref.loadFailed = true;
    rerender(<PixelViewSettings />);
    expect(screen.getByRole("status").textContent).toBe("loadFailed");
  });
});
