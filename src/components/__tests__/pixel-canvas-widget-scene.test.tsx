// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PixelCanvasWidget } from "@/components/pixel-canvas-widget";
import { resetSceneAssetsForTests } from "@/components/iso/scene-canvas";
import { spriteRect } from "@/lib/iso/hit";
import * as sceneRender from "@/lib/iso/render";
import { PIXEL_VIEW_COARSE_POINTER_QUERY, PIXEL_VIEW_PHONE_QUERY } from "@/lib/pixel-view-size";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/app/(dashboard)/workspace-actions", () => ({
  getWorkspaceAgentsAction: async () => ({
    success: true,
    data: [{ key: "wren", name: "Wren", activity: "working", source: "lifecycle" }],
  }),
  getWorkspaceScopeOptionsAction: async () => ({
    success: true,
    data: { groups: [], ungrouped: [] },
  }),
}));
vi.mock("@/contexts/dashboard-event-context", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/contexts/dashboard-event-context")>(),
  useDashboardEventsOptional: () => null,
}));
vi.mock("@/contexts/pixel-activity-context", () => ({
  usePixelActivity: () => ({ open: true, setOpen: vi.fn() }),
}));
vi.mock("@/contexts/pixel-view-preference-context", () => ({
  usePixelViewPreference: () => ({ flat2d: false, loaded: true, loadFailed: false, saving: false, setFlat2d: vi.fn() }),
}));
vi.mock("@/lib/iso/assets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/iso/assets")>();
  return {
    ...actual,
    CharacterProvider: class extends actual.CharacterProvider {
      override async load() {}
    },
    createAssetProvider: () => ({
      provider: new actual.PlaceholderProvider(),
      load: async () => 1,
      failedFrames: () => [],
    }),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetSceneAssetsForTests();
});

it("reveals a tapped agent and moves the zoom buttons above the phone details panel, then restores the whole scene", async () => {
  // An upright 390 × 844 phone with the Pixel View filling its window.
  const phone = { width: 356, height: 744 };
  const panelHeight = 375;
  const panelTop = phone.height - panelHeight;
  vi.useFakeTimers();
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("innerHeight", 844);
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: [PIXEL_VIEW_PHONE_QUERY, PIXEL_VIEW_COARSE_POINTER_QUERY, "(prefers-reduced-motion: reduce)"].includes(query),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(phone.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(phone.height);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "ASIDE" ? phone.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "ASIDE" ? panelHeight : 0;
  });

  // Suppress painting in jsdom while keeping the real draw list, projection, and hit testing.
  const context = new Proxy({} as CanvasRenderingContext2D, {
    get: (target, name) => Reflect.get(target, name) ?? (() => name === "measureText" ? { width: 40 } : undefined),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
  const drawItems = vi.spyOn(sceneRender, "drawItems");

  render(<PixelCanvasWidget defaultScope={{ kind: "all" }} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(32));
  const scene = screen.getByRole("group", { name: "scene" });
  const canvas = screen.getByTestId("pixel-canvas") as HTMLCanvasElement;
  const buttons = screen.getByTestId("pixel-zoom-buttons");
  const canvasTop = () => Number.parseFloat(canvas.style.top);
  const painted = () => {
    const [frame] = drawItems.mock.lastCall!;
    const agent = frame.order.find((item) => item.id === "wren")!;
    const body = spriteRect(agent, frame.view.camera)!;
    return { view: frame.view, top: canvasTop(), body };
  };
  const whole = painted();
  expect(whole.top).toBeGreaterThan(0);
  const x = whole.body.x + whole.body.w / 2;
  const y = whole.top + whole.body.y + whole.body.h / 2;
  expect(y).toBeGreaterThan(panelTop);
  expect(buttons.style.bottom).toBe("8px");
  // jsdom does not compute the canvas bounds from the inline size and offset.
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({
    y: whole.top, width: whole.view.width, height: whole.view.height,
  }));

  const touch = { pointerId: 1, pointerType: "touch", isPrimary: true, button: 0, clientX: x, clientY: y };
  const setPointerCapture = vi.fn();
  Object.assign(scene, { setPointerCapture });
  fireEvent.pointerDown(canvas, { ...touch, buttons: 1 });
  expect(setPointerCapture).toHaveBeenCalledWith(touch.pointerId);
  // A captured touch releases on the scene group, which also receives the browser’s follow-up click.
  fireEvent.pointerUp(scene, { ...touch, buttons: 0 });
  fireEvent.click(scene, { clientX: x, clientY: y });

  const panel = screen.getByRole("complementary", { name: "details" });
  expect(within(panel).getByText("Wren")).toBeTruthy();
  expect(buttons.style.bottom).toBe(`${panelHeight + 8}px`);
  await act(() => vi.advanceTimersByTimeAsync(32));
  const shown = painted();
  expect(shown.top + shown.body.y + shown.body.h).toBeLessThan(panelTop);
  expect(shown.view.camera.pxPerM).toBe(whole.view.camera.pxPerM);

  fireEvent.click(within(panel).getByRole("button", { name: "closeDetails" }));
  await act(() => vi.advanceTimersByTimeAsync(32));
  expect(screen.queryByRole("complementary", { name: "details" })).toBeNull();
  expect(buttons.style.bottom).toBe("8px");
  expect(painted()).toEqual(whole);
});
