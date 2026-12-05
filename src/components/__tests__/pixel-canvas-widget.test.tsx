// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render } from "@testing-library/react";

const fetchAction = vi.hoisted(() => vi.fn());
const ctx = vi.hoisted(() => ({ open: true }));
vi.mock("next-intl", () => ({ useTranslations: () => (k: string) => k }));
vi.mock("@/app/(dashboard)/projects/[uuid]/actions", () => ({ getProjectActiveSessionsAction: fetchAction }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEvent: vi.fn() }));
vi.mock("@/contexts/pixel-activity-context", () => ({
  usePixelActivity: () => ({ open: ctx.open, setOpen: vi.fn(), setAvailable: vi.fn() }),
}));
vi.mock("@/components/pixel-canvas", () => ({ PixelCanvas: () => null }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { PixelCanvasWidget } from "@/components/pixel-canvas-widget";

beforeEach(() => {
  vi.useFakeTimers();
  fetchAction.mockReset().mockResolvedValue({ success: true, data: [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("PixelCanvasWidget recheck", () => {
  it("re-fetches every 30s while open, so a lapsed lease clears without an event", async () => {
    ctx.open = true;
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchAction).toHaveBeenCalledTimes(2);
  });

  it("does not poll while closed", async () => {
    ctx.open = false;
    render(<PixelCanvasWidget projectUuid="p" projectName="P" />);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchAction).not.toHaveBeenCalled();
  });
});
