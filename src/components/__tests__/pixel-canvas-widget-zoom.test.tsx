// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SceneCanvasProps } from "@/components/iso/scene-canvas";

// What the window gives the scene for zooming and moving: the one condition that shows the buttons, the width the
// details panel covers, the agent to bring into view, and the first focus. The shared Dialog is the real one, so the
// first focus is Radix's own; the scene is a stub that keeps its props and offers the box the window focuses.

const fetchAction = vi.hoisted(() => vi.fn());
const ctx = vi.hoisted(() => ({ open: true, setOpen: vi.fn() }));
const pref = vi.hoisted(() => ({ flat2d: false }));
const scene = vi.hoisted(() => ({ props: null as null | SceneCanvasProps }));
vi.mock("next-intl", () => ({
  useTranslations: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}:${JSON.stringify(v)}` : k),
}));
vi.mock("@/app/(dashboard)/workspace-actions", () => ({
  getWorkspaceAgentsAction: fetchAction,
  getWorkspaceScopeOptionsAction: async () => ({
    success: true,
    data: { groups: [], ungrouped: [{ uuid: "p", name: "Current", active: true }, { uuid: "q", name: "Other", active: true }] },
  }),
}));
vi.mock("@/contexts/dashboard-event-context", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/contexts/dashboard-event-context")>(),
  useDashboardEventsOptional: () => null,
}));
vi.mock("@/contexts/pixel-activity-context", () => ({ usePixelActivity: () => ({ open: ctx.open, setOpen: ctx.setOpen }) }));
vi.mock("@/contexts/pixel-view-preference-context", () => ({
  usePixelViewPreference: () => ({ flat2d: pref.flat2d, loaded: true, loadFailed: false, saving: false, setFlat2d: vi.fn() }),
}));
vi.mock("@/components/ui/select", async () => {
  const React = await import("react");
  const Change = React.createContext<(value: string) => void>(() => {});
  type Kids = { children?: React.ReactNode };
  return {
    Select: ({ onValueChange, children }: Kids & { onValueChange: (v: string) => void }) => (
      <Change.Provider value={onValueChange}>{children}</Change.Provider>
    ),
    SelectTrigger: ({ "aria-label": label, ref }: { "aria-label"?: string; ref?: React.Ref<HTMLButtonElement> }) => (
      <button type="button" ref={ref} aria-label={label} />
    ),
    SelectValue: () => null,
    SelectContent: ({ children }: Kids) => <div>{children}</div>,
    SelectGroup: ({ children }: Kids) => <div>{children}</div>,
    SelectLabel: ({ children }: Kids) => <div>{children}</div>,
    // The item takes the widget's own handlers, as the real one does. `data-pick` reports a changed value, which is
    // all the real list reports.
    SelectItem: ({ value, children, ...handlers }: Kids & { value: string } & React.HTMLAttributes<HTMLDivElement>) => {
      const onChange = React.useContext(Change);
      return (
        <div role="option" aria-selected={false} tabIndex={-1} data-option={value} {...handlers}>
          {children}
          <button type="button" data-pick={value} onClick={(event) => (event.stopPropagation(), onChange(value))} />
        </div>
      );
    },
  };
});
vi.mock("@/components/iso/scene-canvas", () => ({
  SceneCanvas: (props: SceneCanvasProps) => {
    scene.props = props;
    return <div data-testid="scene-box" tabIndex={0} ref={props.boxRef} />;
  },
}));

import { PixelCanvasWidget } from "@/components/pixel-canvas-widget";
import { PIXEL_VIEW_FINE_POINTER_QUERY, PIXEL_VIEW_PHONE_QUERY, PIXEL_VIEW_SIZE_KEY } from "@/lib/pixel-view-size";

const agentsData = [
  { key: "w", name: "Wren", activity: "working", source: "lifecycle" },
  { key: "q", name: "Quill", activity: "waiting", source: "lifecycle", wait: { kind: "human", on: "human" } },
];

// The two media queries of the condition, switchable mid-test.
const media = new Map<string, { matches: boolean; listeners: Set<() => void> }>();
function setMedia(query: string, matches: boolean) {
  const entry = media.get(query)!;
  entry.matches = matches;
  act(() => entry.listeners.forEach((fn) => fn()));
}

// Layout that jsdom does not have: the details panel's width and the scene area's.
const layout = { panel: 320, area: 1886 };

async function mount() {
  const view = render(<PixelCanvasWidget defaultScope={{ kind: "all" }} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  return view;
}
const option = (key: string) => document.querySelector<HTMLElement>(`[data-option="${key}"]`)!;
const pick = (key: string) => fireEvent.click(document.querySelector<HTMLElement>(`[data-pick="${key}"]`)!);
const panel = () => screen.queryByRole("complementary", { name: "details" });

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  fetchAction.mockReset().mockResolvedValue({ success: true, data: agentsData });
  ctx.open = true;
  ctx.setOpen = vi.fn();
  pref.flat2d = false;
  scene.props = null;
  layout.panel = 320;
  layout.area = 1886;
  media.clear();
  media.set(PIXEL_VIEW_PHONE_QUERY, { matches: false, listeners: new Set() });
  media.set(PIXEL_VIEW_FINE_POINTER_QUERY, { matches: true, listeners: new Set() });
  vi.stubGlobal("matchMedia", (query: string) => {
    const entry = media.get(query);
    if (!entry) return { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
    return {
      get matches() {
        return entry.matches;
      },
      addEventListener: (_: string, fn: () => void) => entry.listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => entry.listeners.delete(fn),
    };
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "ASIDE" ? layout.panel : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === "pixel-scene-area" ? layout.area : 0;
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Pixel View first focus", () => {
  it("goes to the scene in the isometric view, so the zoom keys work at once", async () => {
    await mount();
    expect(document.activeElement).toBe(screen.getByTestId("scene-box"));
    expect(scene.props!.sceneLabel).toBe("scene");
  });

  it("stays where it was in the flat view: on the scope list", async () => {
    pref.flat2d = true;
    await mount();
    expect(scene.props).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "scope" }));
  });
});

describe("Pixel View zoom buttons", () => {
  it("are shown in a window that is not phone-size on a device with a mouse or trackpad", async () => {
    await mount();
    expect(scene.props!.zoomLabels).toEqual({ zoomIn: "zoomIn", zoomOut: "zoomOut", wholeScene: "wholeScene" });
  });

  it("are hidden in a phone-size window, and on a device without a mouse or trackpad", async () => {
    await mount();
    setMedia(PIXEL_VIEW_PHONE_QUERY, true);
    expect(scene.props!.zoomLabels).toBeNull();
    setMedia(PIXEL_VIEW_PHONE_QUERY, false);
    expect(scene.props!.zoomLabels).not.toBeNull();
    // A tablet: a large window, touch only.
    setMedia(PIXEL_VIEW_FINE_POINTER_QUERY, false);
    expect(scene.props!.zoomLabels).toBeNull();
  });

  it("are hidden where the browser cannot tell", async () => {
    vi.stubGlobal("matchMedia", undefined);
    await mount();
    expect(scene.props!.zoomLabels).toBeNull();
  });
});

describe("Pixel View scope", () => {
  it("gives the scene the scope as its view key, so a switch shows the whole scene again", async () => {
    await mount();
    expect(scene.props!.viewKey).toBe("all");
    pick("w");
    expect(scene.props!.reveal).toEqual({ key: "w" });
    fireEvent.click(document.querySelector<HTMLElement>('[data-pick="project:q"]')!);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(scene.props!.viewKey).toBe("project:q");
    // The agent asked for belonged to the scope that was left.
    expect(scene.props!.reveal).toBeNull();
  });
});

describe("Pixel View picked agent", () => {
  it("is brought into view when it is picked in the list, at either size", async () => {
    await mount();
    expect(scene.props!.reveal).toBeNull();
    pick("q");
    expect(scene.props!.selectedKeys).toEqual(["q"]);
    expect(scene.props!.reveal).toEqual({ key: "q" });
    fireEvent.click(screen.getByRole("button", { name: "fullSize" }));
    pick("w");
    expect(scene.props!.reveal).toEqual({ key: "w" });
  });

  it("is brought into view when it is clicked in the scene: the first of the agents under the click", async () => {
    await mount();
    act(() => scene.props!.onAgentsSelect!(["w", "q"]));
    expect(scene.props!.reveal).toEqual({ key: "w" });
  });

  it("is asked for again when the selected agent is picked again: by mouse, by another pointer and by key", async () => {
    await mount();
    pick("q");
    const asks = () => scene.props!.reveal;
    let last = asks();
    const again = (act: () => void) => {
      act();
      const now = asks();
      const asked = now !== last && now?.key === "q";
      last = now;
      return asked;
    };
    // A mouse selects on the release of its button.
    fireEvent.pointerMove(option("q"), { pointerType: "mouse" });
    expect(again(() => fireEvent.pointerUp(option("q"), { pointerType: "mouse" }))).toBe(true);
    // Its click is not a second choice.
    expect(again(() => fireEvent.click(option("q")))).toBe(false);
    // A finger or a pen selects on the click.
    fireEvent.pointerDown(option("q"), { pointerType: "touch" });
    expect(again(() => fireEvent.pointerUp(option("q"), { pointerType: "touch" }))).toBe(false);
    expect(again(() => fireEvent.click(option("q")))).toBe(true);
    // The keyboard selects with Enter and Space, and with nothing else.
    expect(again(() => fireEvent.keyDown(option("q"), { key: "Enter" }))).toBe(true);
    expect(again(() => fireEvent.keyDown(option("q"), { key: " " }))).toBe(true);
    expect(again(() => fireEvent.keyDown(option("q"), { key: "ArrowDown" }))).toBe(false);
    expect(again(() => fireEvent.keyDown(option("q"), { key: "Escape" }))).toBe(false);
    // A Space within a second of a typed character belongs to a name the list searches for: the list selects
    // nothing then, and neither does this. Enter still chooses, and so does a Space once the search is over.
    fireEvent.keyDown(option("q"), { key: "v" });
    vi.advanceTimersByTime(400);
    expect(again(() => fireEvent.keyDown(option("q"), { key: " " }))).toBe(false);
    vi.advanceTimersByTime(999);
    expect(again(() => fireEvent.keyDown(option("q"), { key: " " }))).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(again(() => fireEvent.keyDown(option("q"), { key: " " }))).toBe(true);
    fireEvent.keyDown(option("q"), { key: "v" });
    expect(again(() => fireEvent.keyDown(option("q"), { key: "Enter" }))).toBe(true);
    expect(again(() => fireEvent.keyDown(option("q"), { key: " " }))).toBe(true);
    // A shortcut is not typing.
    fireEvent.keyDown(option("q"), { key: "v", ctrlKey: true });
    expect(again(() => fireEvent.keyDown(option("q"), { key: " " }))).toBe(true);
    // Enter that confirms a word of an input method is not a choice.
    expect(again(() => fireEvent.keyDown(option("q"), { key: "Enter", isComposing: true }))).toBe(false);
    expect(again(() => fireEvent.keyDown(option("q"), { key: "Enter", keyCode: 229 }))).toBe(false);
  });

  it("is not asked for by the release that only opened the list over the selected item", async () => {
    await mount();
    pick("q");
    const before = scene.props!.reveal;
    fireEvent.pointerMove(option("q"), { pointerType: "mouse" });
    // The list marks the release of the click that opened it as handled, before the item sees it.
    const prevent = (event: Event) => event.preventDefault();
    document.addEventListener("pointerup", prevent, { capture: true, once: true });
    fireEvent.pointerUp(option("q"), { pointerType: "mouse" });
    expect(scene.props!.reveal).toBe(before);
  });

  it("is not asked for on an item that is not the selected one: the list's own change does that", async () => {
    await mount();
    pick("q");
    const before = scene.props!.reveal;
    fireEvent.pointerMove(option("w"), { pointerType: "mouse" });
    fireEvent.pointerUp(option("w"), { pointerType: "mouse" });
    fireEvent.keyDown(option("w"), { key: "Enter" });
    expect(scene.props!.reveal).toBe(before);
  });

  it("does not move the scene where the buttons are hidden", async () => {
    setMedia(PIXEL_VIEW_FINE_POINTER_QUERY, false);
    await mount();
    setMedia(PIXEL_VIEW_FINE_POINTER_QUERY, false);
    pick("q");
    expect(scene.props!.selectedKeys).toEqual(["q"]);
    expect(scene.props!.reveal).toBeNull();
    fireEvent.pointerDown(option("q"), { pointerType: "touch" });
    fireEvent.click(option("q"));
    act(() => scene.props!.onAgentsSelect!(["w"]));
    expect(scene.props!.reveal).toBeNull();
  });

  it("is not asked for by a refresh that keeps or drops the selection", async () => {
    await mount();
    pick("q");
    const before = scene.props!.reveal;
    fetchAction.mockResolvedValue({ success: true, data: [agentsData[0]] });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(scene.props!.selectedKeys).toEqual([]);
    expect(scene.props!.reveal).toBe(before);
  });
});

describe("Pixel View details panel over the scene", () => {
  it("tells the scene how much it covers on the right at full size, and nothing again when it closes", async () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
    pick("q");
    expect(panel()).not.toBeNull();
    // In the same commit as the request: the scene's next frame brings the agent out from under the panel.
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    expect(scene.props!.reveal).toEqual({ key: "q" });
    fireEvent.click(screen.getByRole("button", { name: "closeDetails" }));
    expect(panel()).toBeNull();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
  });

  it("covers nothing at normal size, where the details are below the scene", async () => {
    await mount();
    pick("q");
    expect(panel()).toBeNull();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
  });

  it("covers nothing on the right when the panel lies along the bottom, as wide as the scene", async () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    layout.panel = 600;
    layout.area = 600;
    await mount();
    pick("q");
    expect(panel()).not.toBeNull();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
  });

  it("covers nothing where the buttons are hidden", async () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    setMedia(PIXEL_VIEW_PHONE_QUERY, true);
    pick("q");
    expect(panel()).not.toBeNull();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
    // Back on a desktop-size window the open panel counts at once.
    setMedia(PIXEL_VIEW_PHONE_QUERY, false);
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
  });

  it("follows the panel's width when it changes", async () => {
    let resize: (() => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    pick("q");
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    layout.panel = 280;
    act(() => resize!());
    expect(scene.props!.covered).toEqual({ right: 280, bottom: 0 });
  });

  it("draws the focus ring of the scene around the scene's border", async () => {
    await mount();
    const area = screen.getByTestId("pixel-scene-area").className.split(/\s+/);
    expect(area).toEqual(expect.arrayContaining(["has-[[data-slot=pixel-scene]:focus-visible]:ring-[3px]", "has-[[data-slot=pixel-scene]:focus-visible]:border-ring"]));
  });
});
