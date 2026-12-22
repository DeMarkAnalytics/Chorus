// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PixelFallbackReason } from "@/lib/pixel-view-mode";

const fetchAction = vi.hoisted(() => vi.fn());
const pref = vi.hoisted(() => ({ flat2d: false, setFlat2d: vi.fn() }));
const scene = vi.hoisted(() => ({
  throwOnRender: false,
  onFallback: null as null | ((reason: PixelFallbackReason, error?: unknown) => void),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k),
}));
vi.mock("@/app/(dashboard)/workspace-actions", () => ({
  getWorkspaceAgentsAction: fetchAction,
  getWorkspaceScopeOptionsAction: async () => ({ success: false }),
}));
vi.mock("@/contexts/dashboard-event-context", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/contexts/dashboard-event-context")>(),
  useDashboardEventsOptional: () => null,
}));
vi.mock("@/contexts/pixel-activity-context", () => ({ usePixelActivity: () => ({ open: true, setOpen: vi.fn() }) }));
vi.mock("@/contexts/pixel-view-preference-context", () => ({
  usePixelViewPreference: () => ({ flat2d: pref.flat2d, loaded: true, loadFailed: false, saving: false, setFlat2d: pref.setFlat2d }),
}));
vi.mock("@/components/ui/select", () => {
  type Kids = { children?: React.ReactNode };
  const Pass = ({ children }: Kids) => <div>{children}</div>;
  return { Select: Pass, SelectTrigger: Pass, SelectValue: () => null, SelectContent: Pass, SelectGroup: Pass, SelectLabel: Pass, SelectItem: () => null };
});
vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  return { Dialog: Pass, DialogContent: Pass, DialogTitle: Pass, DialogDescription: Pass };
});
vi.mock("@/components/iso/scene-canvas", () => ({
  SceneCanvas: (props: { onFallback: (reason: PixelFallbackReason, error?: unknown) => void }) => {
    if (scene.throwOnRender) throw new Error("render bug");
    scene.onFallback = props.onFallback;
    return <div data-testid="pixel-canvas" />;
  },
}));

import { PixelCanvasWidget } from "@/components/pixel-canvas-widget";

const P = { kind: "project", projectUuid: "p" } as const;
const agentsData = [
  { key: "w", name: "Agent W", activity: "working", source: "lifecycle" },
  { key: "q", name: "Agent Q", activity: "waiting", source: "lifecycle", wait: { kind: "human", on: "human" } },
];

async function mount() {
  const view = render(<PixelCanvasWidget defaultScope={P} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  return view;
}
const isoShown = () => screen.queryByTestId("pixel-canvas") !== null;
const flatShown = () => screen.queryByTestId("pixel-flat-scene") !== null;

beforeEach(() => {
  vi.useFakeTimers();
  fetchAction.mockReset().mockResolvedValue({ success: true, data: agentsData });
  pref.flat2d = false;
  pref.setFlat2d = vi.fn();
  scene.throwOnRender = false;
  scene.onFallback = null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Pixel View mode", () => {
  it("shows the isometric scene by default, with no notice", async () => {
    await mount();
    expect(isoShown()).toBe(true);
    expect(flatShown()).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("follows the Flat 2D setting both ways without a remount", async () => {
    const { rerender } = await mount();
    pref.flat2d = true;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    expect(flatShown()).toBe(true);
    expect(isoShown()).toBe(false);
    expect(screen.queryByRole("status")).toBeNull();
    pref.flat2d = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    expect(isoShown()).toBe(true);
  });

  it("lists agents by zone in the flat view and opens the detail panel on click", async () => {
    pref.flat2d = true;
    await mount();
    expect(screen.getByRole("group", { name: "zoneDesks" }).textContent).toContain("Agent W");
    expect(screen.getByRole("group", { name: "zoneWaiting" }).textContent).toContain("Agent Q");
    fireEvent.click(screen.getByRole("button", { name: "Agent W" }));
    expect(screen.getByRole("region", { name: "agentActivity" }).textContent).toContain("Agent W");
  });

  it.each<PixelFallbackReason>(["canvas", "sprites", "render"])(
    "falls back to flat with a %s notice and leaves the setting alone",
    async (reason) => {
      await mount();
      act(() => scene.onFallback!(reason));
      expect(flatShown()).toBe(true);
      expect(isoShown()).toBe(false);
      expect(screen.getByRole("status").textContent).toContain(`fallback.${reason}`);
      expect(screen.getByRole("status").textContent).toContain("fallback.settingKept");
      expect(pref.setFlat2d).not.toHaveBeenCalled();
    },
  );

  it("falls back with a render notice when the iso scene throws while rendering", async () => {
    scene.throwOnRender = true;
    await mount();
    expect(flatShown()).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("fallback.render");
    expect(pref.setFlat2d).not.toHaveBeenCalled();
  });

  it("keeps the first fallback reason, and dismissing the notice keeps the flat view", async () => {
    await mount();
    act(() => scene.onFallback!("sprites"));
    expect(screen.getByRole("status").textContent).toContain("fallback.sprites");
    fireEvent.click(screen.getByRole("button", { name: "fallback.dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(flatShown()).toBe(true);
  });

  it("stays flat after a fallback even when the user setting is isometric", async () => {
    const { rerender } = await mount();
    act(() => scene.onFallback!("canvas"));
    pref.flat2d = false;
    rerender(<PixelCanvasWidget defaultScope={P} />);
    expect(flatShown()).toBe(true);
  });
});
