// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PixelFallbackReason } from "@/lib/pixel-view-mode";

// The window's two sizes. The shared Dialog is the real one here, so Esc, the focus trap and where focus goes on close
// are Radix's own; the scene is a stub that counts its mounts, since a remount would reset the agents' positions.

const fetchAction = vi.hoisted(() => vi.fn());
const ctx = vi.hoisted(() => ({ open: true, setOpen: vi.fn() }));
const pref = vi.hoisted(() => ({ flat2d: false }));
const scene = vi.hoisted(() => ({
  mounts: 0,
  // Keys the stub selects from a layout effect of the next commit that brings it new agents.
  selectOnNewAgents: null as null | string[],
  props: null as null | {
    agents: Array<{ key: string; home: number; zone: string }>;
    fill?: boolean;
    selectedKeys?: readonly string[];
    onAgentsSelect: (keys: string[]) => void;
    onFallback: (reason: PixelFallbackReason) => void;
  },
}));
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
    // A real button, so the widget can hand it focus.
    SelectTrigger: ({ "aria-label": label, ref }: { "aria-label"?: string; ref?: React.Ref<HTMLButtonElement> }) => (
      <button type="button" ref={ref} aria-label={label} />
    ),
    SelectValue: () => null,
    SelectContent: ({ children }: Kids) => <div>{children}</div>,
    SelectGroup: ({ children }: Kids) => <div>{children}</div>,
    SelectLabel: ({ children }: Kids) => <div>{children}</div>,
    SelectItem: ({ value, children }: Kids & { value: string }) => {
      const onChange = React.useContext(Change);
      return <button type="button" data-option={value} onClick={() => onChange(value)}>{children}</button>;
    },
  };
});
vi.mock("@/components/iso/scene-canvas", async () => {
  const React = await import("react");
  return {
    SceneCanvas: (props: NonNullable<typeof scene.props>) => {
      scene.props = props;
      React.useEffect(() => {
        scene.mounts++;
      }, []);
      React.useLayoutEffect(() => {
        const keys = scene.selectOnNewAgents;
        scene.selectOnNewAgents = null;
        if (keys) props.onAgentsSelect(keys);
      }, [props.agents]);
      return <div data-testid="pixel-canvas" />;
    },
  };
});

import { PixelCanvasWidget } from "@/components/pixel-canvas-widget";
import { PIXEL_VIEW_PHONE_QUERY, PIXEL_VIEW_SIZE_KEY } from "@/lib/pixel-view-size";

const P = { kind: "project", projectUuid: "p" } as const;
const agentsData = [
  { key: "w", name: "Agent W", activity: "working", source: "lifecycle" },
  { key: "q", name: "Agent Q", activity: "waiting", source: "lifecycle", wait: { kind: "human", on: "human" } },
  { key: "r", name: "Agent R", activity: "researching", source: "reported", reason: "Reading the docs" },
];

// The phone-size media query, switchable mid-test.
const phone = { matches: false, listeners: new Set<() => void>() };
function setPhone(matches: boolean) {
  phone.matches = matches;
  act(() => phone.listeners.forEach((fn) => fn()));
}

async function mount() {
  const view = render(<PixelCanvasWidget defaultScope={P} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  return view;
}
const dialog = () => screen.getByRole("dialog");
const size = () => dialog().getAttribute("data-size");
const sizeButton = () => screen.queryByRole("button", { name: /^(fullSize|normalSize)$/ });
const stored = () => window.localStorage.getItem(PIXEL_VIEW_SIZE_KEY);
const regions = () => screen.queryAllByRole("region", { name: "agentActivity" });
const panel = () => screen.queryByRole("complementary", { name: "details" });
const select = (keys: string[]) => act(() => scene.props!.onAgentsSelect(keys));

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  fetchAction.mockReset().mockResolvedValue({ success: true, data: agentsData });
  ctx.open = true;
  ctx.setOpen = vi.fn();
  pref.flat2d = false;
  scene.mounts = 0;
  scene.selectOnNewAgents = null;
  scene.props = null;
  phone.matches = false;
  phone.listeners.clear();
  vi.stubGlobal("matchMedia", (query: string) => {
    if (query !== PIXEL_VIEW_PHONE_QUERY) return { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
    return {
      get matches() {
        return phone.matches;
      },
      addEventListener: (_: string, fn: () => void) => phone.listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => phone.listeners.delete(fn),
    };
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

describe("Pixel View size button", () => {
  it("opens at normal size, and the button names the size it switches to, both ways", async () => {
    await mount();
    expect(size()).toBe("normal");
    expect(scene.props!.fill).toBe(false);
    expect(sizeButton()!.textContent).toBe("fullSize");

    fireEvent.click(sizeButton()!);
    expect(size()).toBe("full");
    expect(scene.props!.fill).toBe(true);
    expect(sizeButton()!.textContent).toBe("normalSize");
    expect(stored()).toBe("full");

    fireEvent.click(sizeButton()!);
    expect(size()).toBe("normal");
    expect(scene.props!.fill).toBe(false);
    expect(sizeButton()!.textContent).toBe("fullSize");
    expect(stored()).toBe("normal");
  });

  it("is a button reachable by keyboard, and keeps focus across a switch", async () => {
    await mount();
    const button = sizeButton()!;
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("tabindex")).not.toBe("-1");
    expect(button.hasAttribute("disabled")).toBe(false);
    button.focus();
    fireEvent.click(button);
    // The same element, relabelled: a keyboard user can press it again at once.
    expect(sizeButton()).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it("covers the page at full size and is a capped window at normal size", async () => {
    await mount();
    const normal = dialog().className.split(/\s+/);
    expect(normal).toEqual(expect.arrayContaining(["w-[90vw]", "max-w-[1400px]", "sm:max-w-[1400px]", "max-h-[90dvh]", "overflow-y-auto"]));
    fireEvent.click(sizeButton()!);
    const full = dialog().className.split(/\s+/);
    expect(full).toEqual(expect.arrayContaining(["inset-0", "max-w-none", "sm:max-w-none", "translate-x-0", "translate-y-0", "rounded-none", "border-0"]));
    // Nothing of the shared dialog's centring, width caps, corners or border is left to fight the overrides.
    for (const base of ["top-[50%]", "left-[50%]", "translate-x-[-50%]", "translate-y-[-50%]", "max-w-[calc(100%-2rem)]", "sm:max-w-lg", "rounded-lg", "border", "w-[90vw]", "max-h-[90dvh]"]) {
      expect(full).not.toContain(base);
    }
  });
});

describe("Pixel View remembered size", () => {
  it("opens at the size last stored in this browser", async () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    expect(size()).toBe("full");
    expect(sizeButton()!.textContent).toBe("normalSize");
  });

  it("opens at normal size for an unknown stored value", async () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "huge");
    await mount();
    expect(size()).toBe("normal");
  });

  it("opens at normal size and still switches both ways when storage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    await mount();
    expect(size()).toBe("normal");
    fireEvent.click(sizeButton()!);
    expect(size()).toBe("full");
    fireEvent.click(sizeButton()!);
    expect(size()).toBe("normal");
  });
});

describe("Pixel View on a phone-size browser", () => {
  it("fills the screen, hides the size button and leaves nothing in storage", async () => {
    phone.matches = true;
    await mount();
    expect(size()).toBe("full");
    expect(scene.props!.fill).toBe(true);
    expect(sizeButton()).toBeNull();
    expect(stored()).toBeNull();
  });

  it("does not change a remembered size, and goes back to it when the browser grows", async () => {
    window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "normal");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    phone.matches = true;
    await mount();
    expect(size()).toBe("full");
    expect(setItem).not.toHaveBeenCalled();
    expect(stored()).toBe("normal");

    setPhone(false);
    expect(size()).toBe("normal");
    expect(sizeButton()!.textContent).toBe("fullSize");
    expect(setItem).not.toHaveBeenCalled();

    // A window dragged narrow fills the screen again without forgetting a later choice.
    fireEvent.click(sizeButton()!);
    expect(stored()).toBe("full");
    setItem.mockClear();
    setPhone(true);
    expect(sizeButton()).toBeNull();
    setPhone(false);
    expect(size()).toBe("full");
    expect(setItem).not.toHaveBeenCalled();
    expect(scene.mounts).toBe(1);
  });
});

describe("Pixel View size switch keeps the view", () => {
  it("keeps the picked scope, the selected agents and the mounted scene with its agents", async () => {
    await mount();
    fireEvent.click(document.querySelector('[data-option="project:q"]')!);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchAction).toHaveBeenLastCalledWith({ kind: "project", projectUuid: "q" });
    expect(screen.getByText("Other — title")).toBeTruthy();
    select(["w", "r"]);
    const seats = scene.props!.agents.map((a) => `${a.key}:${a.zone}:${a.home}`);
    const node = screen.getByTestId("pixel-canvas");
    const fetches = fetchAction.mock.calls.length;

    for (const expected of ["full", "normal", "full"]) {
      fireEvent.click(sizeButton()!);
      expect(size()).toBe(expected);
      expect(screen.getByText("Other — title")).toBeTruthy();
      expect(scene.props!.selectedKeys).toEqual(["w", "r"]);
      expect(regions().map((r) => within(r).getByRole("heading").textContent)).toEqual(["Agent W", "Agent R"]);
      expect(scene.props!.agents.map((a) => `${a.key}:${a.zone}:${a.home}`)).toEqual(seats);
      // The same scene instance and DOM node: no remount, so no walk or position is reset.
      expect(scene.mounts).toBe(1);
      expect(screen.getByTestId("pixel-canvas")).toBe(node);
    }
    expect(fetchAction.mock.calls.length).toBe(fetches);
  });

  it("keeps the flat view mounted too", async () => {
    pref.flat2d = true;
    await mount();
    const node = screen.getByTestId("pixel-flat-scene");
    const card = () => within(screen.getByTestId("pixel-flat-scene")).getByRole("button", { name: "Agent Q" });
    fireEvent.click(card());
    fireEvent.click(sizeButton()!);
    expect(size()).toBe("full");
    expect(screen.getByTestId("pixel-flat-scene")).toBe(node);
    expect(card().getAttribute("aria-pressed")).toBe("true");
    expect(within(panel()!).getByRole("heading", { name: "Agent Q" })).toBeTruthy();
    fireEvent.click(sizeButton()!);
    expect(screen.getByTestId("pixel-flat-scene")).toBe(node);
  });

  it("moves the agent list into the header at full size and back under the scene at normal size", async () => {
    await mount();
    const area = screen.getByTestId("pixel-scene-area");
    const after = (node: Element) => Boolean(area.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after(screen.getByRole("button", { name: "inspectAgent" }))).toBe(true);
    fireEvent.click(sizeButton()!);
    expect(after(screen.getByRole("button", { name: "inspectAgent" }))).toBe(false);
    expect(screen.getAllByRole("button", { name: "inspectAgent" })).toHaveLength(1);
  });
});

describe("Pixel View agent details", () => {
  it("stay below the scene at normal size, with no panel and no close button", async () => {
    await mount();
    select(["w", "q"]);
    expect(regions()).toHaveLength(2);
    expect(panel()).toBeNull();
    expect(screen.queryByRole("button", { name: "closeDetails" })).toBeNull();
    const area = screen.getByTestId("pixel-scene-area");
    for (const region of regions()) {
      expect(area.contains(region)).toBe(false);
      expect(area.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("are scrolled into view at normal size when a selection opens or changes them, and never at full size", async () => {
    const scrolled: Array<{ node: Element; arg: unknown }> = [];
    Element.prototype.scrollIntoView = function (arg?: unknown) {
      scrolled.push({ node: this, arg });
    };
    try {
      await mount();
      expect(scrolled).toHaveLength(0);
      select(["w"]);
      expect(scrolled).toHaveLength(1);
      // Just far enough to show them: the nearest edge, not the top of the window.
      expect(scrolled[0].arg).toEqual({ block: "nearest" });
      expect(scrolled[0].node.contains(regions()[0])).toBe(true);
      select(["w", "q"]);
      expect(scrolled).toHaveLength(2);
      // A refresh that returns the same agents does not scroll again.
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(scrolled).toHaveLength(2);
      fireEvent.click(sizeButton()!);
      expect(scrolled).toHaveLength(2);
      select(["r"]);
      expect(scrolled).toHaveLength(2);
      // Back at normal size with an agent still selected: the switch itself does not scroll.
      fireEvent.click(sizeButton()!);
      expect(regions()).toHaveLength(1);
      expect(scrolled).toHaveLength(2);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("are scrolled into view when the agent is picked in the list or in the flat view", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this);
    };
    try {
      pref.flat2d = true;
      await mount();
      fireEvent.click(document.querySelector('[data-option="w"]')!);
      expect(regions().map((r) => within(r).getByRole("heading").textContent)).toEqual(["Agent W"]);
      expect(scrolled).toHaveLength(1);
      fireEvent.click(within(screen.getByTestId("pixel-flat-scene")).getByRole("button", { name: "Agent Q" }));
      expect(regions().map((r) => within(r).getByRole("heading").textContent)).toEqual(["Agent Q"]);
      expect(scrolled).toHaveLength(2);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("are not scrolled to when a refresh drops one of the selected agents", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this);
    };
    try {
      await mount();
      select(["w", "q"]);
      expect(regions()).toHaveLength(2);
      expect(scrolled).toHaveLength(1);
      // Agent Q leaves before the next refresh. Its details go, and the window stays where the person left it.
      fetchAction.mockResolvedValue({ success: true, data: agentsData.filter((agent) => agent.key !== "q") });
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(regions().map((r) => within(r).getByRole("heading").textContent)).toEqual(["Agent W"]);
      expect(scrolled).toHaveLength(1);
      // Selecting again scrolls again.
      select(["r"]);
      expect(scrolled).toHaveLength(2);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("are scrolled to by the render that shows them, when a selection lands before a refresh's effects have run", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this);
    };
    try {
      await mount();
      // The selection is made inside the refresh's own commit, so that commit's effects run before the details exist.
      scene.selectOnNewAgents = ["w"];
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(regions()).toHaveLength(1);
      expect(scrolled).toHaveLength(1);
      expect(scrolled[0].contains(regions()[0])).toBe(true);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("open in a panel over the scene at full size, listing every selected agent in one scrolling list", async () => {
    await mount();
    fireEvent.click(sizeButton()!);
    expect(panel()).toBeNull();
    select(["w", "q", "r"]);
    const aside = panel()!;
    expect(screen.getByTestId("pixel-scene-area").contains(aside)).toBe(true);
    expect(within(aside).getAllByRole("region", { name: "agentActivity" }).map((r) => within(r).getByRole("heading").textContent)).toEqual([
      "Agent W",
      "Agent Q",
      "Agent R",
    ]);
    expect(regions()).toHaveLength(3);
    // Positioned over the scene, so the scene's box does not change; the list inside is what scrolls.
    expect(aside.className.split(/\s+/)).toEqual(expect.arrayContaining(["absolute", "sm:end-0", "sm:w-80", "inset-x-0", "bottom-0"]));
    const list = within(aside).getAllByRole("region")[0].parentElement!;
    expect(list.className.split(/\s+/)).toEqual(expect.arrayContaining(["overflow-y-auto", "min-h-0"]));
    expect(scene.props!.fill).toBe(true);
  });

  it("the panel's close button clears the selection and hands focus to the agent list", async () => {
    await mount();
    fireEvent.click(sizeButton()!);
    select(["w", "q"]);
    const close = screen.getByRole("button", { name: "closeDetails" });
    close.focus();
    fireEvent.click(close);
    expect(panel()).toBeNull();
    expect(regions()).toHaveLength(0);
    expect(scene.props!.selectedKeys).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "inspectAgent" }));
    // The view itself stays open.
    expect(ctx.setOpen).not.toHaveBeenCalled();
    expect(scene.mounts).toBe(1);
  });

  it("moves the same details between the two placements on a size switch", async () => {
    await mount();
    select(["r"]);
    expect(regions()[0].textContent).toContain("Reading the docs");
    fireEvent.click(sizeButton()!);
    expect(within(panel()!).getByRole("region").textContent).toContain("Reading the docs");
    fireEvent.click(sizeButton()!);
    expect(panel()).toBeNull();
    expect(regions()[0].textContent).toContain("Reading the docs");
  });

  it("uses the panel on a phone-size browser as well", async () => {
    phone.matches = true;
    await mount();
    select(["w"]);
    expect(within(panel()!).getAllByRole("region")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "closeDetails" }));
    expect(panel()).toBeNull();
  });
});

describe("Pixel View Esc, focus and notices at both sizes", () => {
  it.each(["normal", "full"] as const)("Esc closes the view at %s size, with or without the details open", async (which) => {
    if (which === "full") window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    await mount();
    expect(size()).toBe(which);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(ctx.setOpen).toHaveBeenCalledTimes(1);
    expect(ctx.setOpen).toHaveBeenLastCalledWith(false);

    select(["w"]);
    expect(regions()).toHaveLength(1);
    const inside = screen.getByRole("button", { name: which === "full" ? "closeDetails" : "inspectAgent" });
    inside.focus();
    expect(document.activeElement).toBe(inside);
    fireEvent.keyDown(inside, { key: "Escape" });
    // One dialog, not two: Esc from the details closes the whole view too.
    expect(ctx.setOpen).toHaveBeenCalledTimes(2);
    expect(ctx.setOpen).toHaveBeenLastCalledWith(false);
  });

  it.each(["normal", "full"] as const)("keeps focus inside the view while open at %s size, and returns it to the opener on close", async (which) => {
    if (which === "full") window.localStorage.setItem(PIXEL_VIEW_SIZE_KEY, "full");
    ctx.open = false;
    const App = () => (
      <>
        <button type="button">opener</button>
        <button type="button">other</button>
        <PixelCanvasWidget defaultScope={P} />
      </>
    );
    const { rerender } = render(<App />);
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    ctx.open = true;
    rerender(<App />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(size()).toBe(which);
    expect(dialog().contains(document.activeElement)).toBe(true);
    // Switching size and opening details in between does not lose the way back.
    fireEvent.click(sizeButton()!);
    select(["w"]);
    fireEvent.click(sizeButton()!);

    ctx.open = false;
    rerender(<App />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to the control that opened the popover when the opener left with that popover", async () => {
    ctx.open = false;
    const App = ({ popover }: { popover: boolean }) => (
      <>
        <button type="button" aria-controls="presence-popover">pill</button>
        {popover && (
          <div id="presence-popover" role="dialog">
            <button type="button">open workspace</button>
          </div>
        )}
        <PixelCanvasWidget defaultScope={P} />
      </>
    );
    const { rerender } = render(<App popover />);
    screen.getByRole("button", { name: "open workspace" }).focus();
    ctx.open = true;
    rerender(<App popover />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    // The popover closes as the view takes focus, as the real one does.
    rerender(<App popover={false} />);
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);

    ctx.open = false;
    rerender(<App popover={false} />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "pill" }));
  });

  it("leaves focus alone on close when nothing had it on open, or when a details link closed the view", async () => {
    ctx.open = false;
    const App = () => (
      <>
        <button type="button">opener</button>
        <PixelCanvasWidget defaultScope={P} />
      </>
    );
    const { rerender } = render(<App />);
    ctx.open = true;
    rerender(<App />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    ctx.open = false;
    rerender(<App />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement).toBe(document.body);

    // Opened from the opener this time, then closed by following a link: focus is the new page's to place.
    fetchAction.mockResolvedValue({
      success: true,
      data: [{ ...agentsData[0], entity: { type: "task", uuid: "t1", title: "Build it", projectUuid: "p" } }],
    });
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    ctx.open = true;
    rerender(<App />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    select(["w"]);
    const link = screen.getByRole("link", { name: "Build it" });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(ctx.setOpen).toHaveBeenLastCalledWith(false);
    ctx.open = false;
    rerender(<App />);
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement).not.toBe(opener);
  });

  it("shows the fallback notice at both sizes", async () => {
    await mount();
    act(() => scene.props!.onFallback("sprites"));
    const notice = () => screen.getByRole("status").textContent;
    expect(notice()).toContain("fallback.sprites");
    fireEvent.click(sizeButton()!);
    expect(size()).toBe("full");
    expect(notice()).toContain("fallback.sprites");
    expect(notice()).toContain("fallback.settingKept");
    expect(screen.getByTestId("pixel-flat-scene")).toBeTruthy();
    fireEvent.click(sizeButton()!);
    expect(notice()).toContain("fallback.sprites");
  });

  it("shows the refresh message at both sizes", async () => {
    fetchAction.mockReset().mockResolvedValueOnce({ success: true, data: agentsData }).mockRejectedValue(new Error("offline"));
    await mount();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByRole("status").textContent).toBe("refreshFailed");
    fireEvent.click(sizeButton()!);
    expect(size()).toBe("full");
    expect(screen.getByRole("status").textContent).toBe("refreshFailed");
    // The last roster is still drawn under the message.
    expect(scene.props!.agents).toHaveLength(3);
    fireEvent.click(sizeButton()!);
    expect(screen.getByRole("status").textContent).toBe("refreshFailed");
  });
});
