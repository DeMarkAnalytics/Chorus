// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SceneCanvasProps } from "@/components/iso/scene-canvas";

// What the window gives the scene for zooming and moving: the buttons and their size, how much the details panel
// covers on the right or along the bottom, the agent to bring into view, and the first focus. The shared Dialog is the real one, so the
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
import { PIXEL_VIEW_COARSE_POINTER_QUERY, PIXEL_VIEW_PHONE_QUERY, PIXEL_VIEW_SIZE_KEY } from "@/lib/pixel-view-size";

const agentsData = [
  { key: "w", name: "Wren", activity: "working", source: "lifecycle" },
  { key: "q", name: "Quill", activity: "waiting", source: "lifecycle", wait: { kind: "human", on: "human" } },
];

// The media queries the window reads, switchable mid-test.
const media = new Map<string, { matches: boolean; listeners: Set<() => void> }>();
function setMedia(query: string, matches: boolean) {
  const entry = media.get(query)!;
  entry.matches = matches;
  act(() => entry.listeners.forEach((fn) => fn()));
}

// Layout that jsdom does not have: the details panel's width and height, and the scene area's width.
const layout = { panel: 320, panelHeight: 600, area: 1886 };
// The window, wider than tall unless a test turns it.
const win = { width: 1920, height: 1080 };

/** A ResizeObserver whose callback the test calls: the browser's word that the panel or the scene area changed size. */
function observeResizes(): () => void {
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
  return () => act(() => resize!());
}

/** An upright phone: a phone-size window, the panel along the bottom as wide as the scene. */
function uprightPhone(panelHeight = 180) {
  setMedia(PIXEL_VIEW_PHONE_QUERY, true);
  Object.assign(layout, { panel: 356, area: 356, panelHeight });
  Object.assign(win, { width: 390, height: 844 });
}
/** The same phone held sideways: still phone-size, the panel on the right. */
function sidewaysPhone() {
  setMedia(PIXEL_VIEW_PHONE_QUERY, true);
  Object.assign(layout, { panel: 320, area: 810, panelHeight: 312 });
  Object.assign(win, { width: 844, height: 390 });
}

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
  Object.assign(layout, { panel: 320, panelHeight: 600, area: 1886 });
  Object.assign(win, { width: 1920, height: 1080 });
  media.clear();
  media.set(PIXEL_VIEW_PHONE_QUERY, { matches: false, listeners: new Set() });
  media.set(PIXEL_VIEW_COARSE_POINTER_QUERY, { matches: false, listeners: new Set() });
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
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "ASIDE" ? layout.panelHeight : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === "pixel-scene-area" ? layout.area : 0;
  });
  vi.spyOn(window, "innerWidth", "get").mockImplementation(() => win.width);
  vi.spyOn(window, "innerHeight", "get").mockImplementation(() => win.height);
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
  it("are shown at the mouse's size in a window that is not phone-size on a device with a mouse or trackpad", async () => {
    await mount();
    expect(scene.props!.zoomLabels).toEqual({ zoomIn: "zoomIn", zoomOut: "zoomOut", wholeScene: "wholeScene" });
    expect(scene.props!.largeButtons).toBe(false);
  });

  it("are shown in a phone-size window and on a device without a mouse or trackpad as well, at a finger's size", async () => {
    await mount();
    setMedia(PIXEL_VIEW_PHONE_QUERY, true);
    expect(scene.props!.zoomLabels).not.toBeNull();
    expect(scene.props!.largeButtons).toBe(true);
    setMedia(PIXEL_VIEW_PHONE_QUERY, false);
    expect(scene.props!.largeButtons).toBe(false);
    // A tablet: a large window whose main pointer is a finger. A laptop with a touch screen has a finger among its
    // pointers too, and keeps the mouse's size: the query asks for the main pointer.
    expect(PIXEL_VIEW_COARSE_POINTER_QUERY).toBe("(pointer: coarse)");
    setMedia(PIXEL_VIEW_COARSE_POINTER_QUERY, true);
    expect(scene.props!.zoomLabels).not.toBeNull();
    expect(scene.props!.largeButtons).toBe(true);
  });

  it("are shown at the mouse's size where the browser cannot tell", async () => {
    vi.stubGlobal("matchMedia", undefined);
    await mount();
    expect(scene.props!.zoomLabels).not.toBeNull();
    expect(scene.props!.largeButtons).toBe(false);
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

  it("is brought into view in a phone-size window and on a device without a mouse as well", async () => {
    await mount();
    setMedia(PIXEL_VIEW_PHONE_QUERY, true);
    pick("q");
    expect(scene.props!.selectedKeys).toEqual(["q"]);
    expect(scene.props!.reveal).toEqual({ key: "q" });
    // Picked again in the list with a finger: asked for again.
    const before = scene.props!.reveal;
    fireEvent.pointerDown(option("q"), { pointerType: "touch" });
    fireEvent.click(option("q"));
    expect(scene.props!.reveal).toEqual({ key: "q" });
    expect(scene.props!.reveal).not.toBe(before);
    // A tap on the scene that lands on several agents: the topmost one.
    setMedia(PIXEL_VIEW_PHONE_QUERY, false);
    setMedia(PIXEL_VIEW_COARSE_POINTER_QUERY, true);
    act(() => scene.props!.onAgentsSelect!(["w", "q"]));
    expect(scene.props!.reveal).toEqual({ key: "w" });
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

  it("tells the scene the panel's height when it lies along the bottom, as wide as the scene", async () => {
    await mount();
    uprightPhone(180);
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
    pick("q");
    expect(panel()).not.toBeNull();
    // In the same commit as the request, so the scene's next frame shows the agent above the panel.
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 180 });
    expect(scene.props!.reveal).toEqual({ key: "q" });
    fireEvent.click(screen.getByRole("button", { name: "closeDetails" }));
    expect(panel()).toBeNull();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
  });

  it("measures the panel again for each selection, whose details can be taller", async () => {
    await mount();
    uprightPhone(180);
    pick("q");
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 180 });
    // Two agents under one tap: two cards, and a taller panel, known before the scene's next frame.
    layout.panelHeight = 300;
    act(() => scene.props!.onAgentsSelect!(["w", "q"]));
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 300 });
    expect(scene.props!.reveal).toEqual({ key: "w" });
  });

  it("does not measure again for a refresh of the agents that keeps the selection", async () => {
    let observers = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor() {
          observers++;
        }
        observe() {}
        disconnect() {}
      },
    );
    await mount();
    uprightPhone(180);
    pick("q");
    const built = observers;
    expect(built).toBeGreaterThan(0);
    const covered = scene.props!.covered;
    // The same agents again, in a new list.
    fetchAction.mockResolvedValue({ success: true, data: agentsData.map((agent) => ({ ...agent })) });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(fetchAction.mock.calls.length).toBeGreaterThan(1);
    expect(scene.props!.selectedKeys).toEqual(["q"]);
    expect(observers).toBe(built);
    expect(scene.props!.covered).toBe(covered);
  });

  it("does not ask when the view goes to full size with an agent selected, also when the window was turned meanwhile", async () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    pick("q");
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    const asked = scene.props!.reveal;
    // Normal size: the details are below the scene and cover nothing.
    fireEvent.click(screen.getByRole("button", { name: "normalSize" }));
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 0 });
    // The window becomes taller than wide while nothing is covered, and then the view fills it again.
    Object.assign(win, { width: 900, height: 1200 });
    fireEvent.click(screen.getByRole("button", { name: "fullSize" }));
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    expect(scene.props!.selectedKeys).toEqual(["q"]);
    expect(scene.props!.reveal).toBe(asked);
  });

  it("asks again when the panel changes sides in a window that stays wider than tall", async () => {
    const resized = observeResizes();
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    pick("q");
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    const asked = scene.props!.reveal;
    // A window made narrow: the panel is now as wide as the scene, along its bottom. Still wider than tall.
    Object.assign(win, { width: 600, height: 500 });
    Object.assign(layout, { panel: 566, area: 566, panelHeight: 200 });
    resized();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 200 });
    expect(scene.props!.reveal).toEqual({ key: "q" });
    expect(scene.props!.reveal).not.toBe(asked);
  });

  it("follows the panel's size when it changes, without asking for the agent again", async () => {
    const resized = observeResizes();
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    pick("q");
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    const asked = scene.props!.reveal;
    layout.panel = 280;
    resized();
    expect(scene.props!.covered).toEqual({ right: 280, bottom: 0 });
    // Along the bottom, the height: a refresh can change what the details say.
    uprightPhone(180);
    pick("w");
    const again = scene.props!.reveal;
    expect(again).not.toBe(asked);
    layout.panelHeight = 231;
    resized();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 231 });
    // Agents walk: the scene is asked for one once per selection, and does not follow it.
    expect(scene.props!.reveal).toBe(again);
    // A resize that changes nothing gives the scene the same object: nothing for it to work out again.
    const same = scene.props!.covered;
    resized();
    expect(scene.props!.covered).toBe(same);
  });

  it("measures the panel again for a selection that shows the same agent first, before any resize is told", async () => {
    await mount();
    uprightPhone(180);
    act(() => scene.props!.onAgentsSelect!(["q", "w"]));
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 180 });
    // One of the two: the panel is lower now, and the scene's next frame must know.
    layout.panelHeight = 120;
    act(() => scene.props!.onAgentsSelect!(["q"]));
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 120 });
  });

  it("asks for the selected agent again when the device is turned, and not for a resize that keeps it upright", async () => {
    const resized = observeResizes();
    await mount();
    uprightPhone(180);
    act(() => scene.props!.onAgentsSelect!(["q", "w"]));
    const upright = scene.props!.reveal;
    expect(upright).toEqual({ key: "q" });
    // A resize that keeps the window upright and the panel along the bottom: a browser bar that slides away.
    win.height = 900;
    resized();
    expect(scene.props!.reveal).toBe(upright);
    // Turned: wider than tall now, and the panel is on the right.
    sidewaysPhone();
    resized();
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    const sideways = scene.props!.reveal;
    expect(sideways).toEqual({ key: "q" });
    expect(sideways).not.toBe(upright);
    // The browser tells of the same turn once more (the panel, then the scene area): nothing new.
    resized();
    expect(scene.props!.reveal).toBe(sideways);
    // And back upright.
    uprightPhone(180);
    resized();
    expect(scene.props!.covered).toEqual({ right: 0, bottom: 180 });
    expect(scene.props!.reveal).toEqual({ key: "q" });
    expect(scene.props!.reveal).not.toBe(sideways);
  });

  it("asks again on a tablet whose panel stays on the right when it is turned", async () => {
    const resized = observeResizes();
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    setMedia(PIXEL_VIEW_COARSE_POINTER_QUERY, true);
    Object.assign(win, { width: 820, height: 1180 });
    layout.area = 786;
    await mount();
    pick("q");
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    const upright = scene.props!.reveal;
    Object.assign(win, { width: 1180, height: 820 });
    layout.area = 1146;
    resized();
    expect(scene.props!.covered).toEqual({ right: 320, bottom: 0 });
    expect(scene.props!.reveal).toEqual({ key: "q" });
    expect(scene.props!.reveal).not.toBe(upright);
  });

  it("does not ask again for a turn after the details were closed and opened", async () => {
    const resized = observeResizes();
    await mount();
    uprightPhone(180);
    pick("q");
    fireEvent.click(screen.getByRole("button", { name: "closeDetails" }));
    sidewaysPhone();
    resized();
    expect(panel()).toBeNull();
    // Opened sideways: one request, for the selection itself.
    pick("w");
    const asked = scene.props!.reveal;
    expect(asked).toEqual({ key: "w" });
    resized();
    expect(scene.props!.reveal).toBe(asked);
  });

  it("covers nothing in the flat view, whose cards make room for the panel themselves", async () => {
    pref.flat2d = true;
    await mount();
    uprightPhone(180);
    expect(scene.props).toBeNull();
  });

  it("draws the focus ring of the scene around the scene's border", async () => {
    await mount();
    const area = screen.getByTestId("pixel-scene-area").className.split(/\s+/);
    expect(area).toEqual(expect.arrayContaining(["has-[[data-slot=pixel-scene]:focus-visible]:ring-[3px]", "has-[[data-slot=pixel-scene]:focus-visible]:border-ring"]));
  });
});
