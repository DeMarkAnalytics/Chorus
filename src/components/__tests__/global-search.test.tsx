// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import * as React from "react";

// Polyfill for Radix's measurement code paths inside the dialog.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
  ResizeObserverStub;

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
}));

vi.mock("next-intl", async () => {
  const en = (await import("../../../messages/en.json")).default as Record<
    string,
    unknown
  >;
  function resolveKey(ns: string, key: string): string {
    const path = ns ? `${ns}.${key}`.split(".") : key.split(".");
    let node: unknown = en;
    for (const p of path) {
      if (node && typeof node === "object" && p in (node as Record<string, unknown>)) {
        node = (node as Record<string, unknown>)[p];
      } else {
        return `${ns ? ns + "." : ""}${key}`;
      }
    }
    return typeof node === "string" ? node : `${ns ? ns + "." : ""}${key}`;
  }
  return {
    useTranslations: (ns?: string) => (key: string, _values?: Record<string, unknown>) =>
      resolveKey(ns ?? "", key),
  };
});

// framer-motion: pass-through so jsdom doesn't choke on its layout effects.
vi.mock("framer-motion", async () => {
  const ReactMod = await import("react");
  type DivProps = React.PropsWithChildren<React.HTMLAttributes<HTMLDivElement>> & {
    initial?: unknown;
    animate?: unknown;
    exit?: unknown;
    transition?: unknown;
    layout?: unknown;
  };
  const Div = ReactMod.forwardRef<HTMLDivElement, DivProps>((props, ref) => {
    const { initial, animate, exit, transition, layout, ...rest } = props;
    void initial;
    void animate;
    void exit;
    void transition;
    void layout;
    return ReactMod.createElement("div", { ref, ...rest });
  });
  return {
    motion: { div: Div, button: Div },
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { GlobalSearch } from "@/components/global-search";
import { statusPill } from "@/lib/status-colors";

let sampleResults: Array<Record<string, string>> = [
  {
    entityType: "task" as const,
    uuid: "task-1",
    title: "Sample Task",
    projectUuid: "proj-1",
    updatedAt: new Date().toISOString(),
  },
];

async function openSearchAndLoadResults() {
  render(<GlobalSearch />);

  // Open the search dialog via Cmd+K (the only way the dialog mounts).
  await act(async () => {
    fireEvent.keyDown(window, { key: "k", metaKey: true });
  });

  const input = (await screen.findByPlaceholderText(/search/i)) as HTMLInputElement;

  // Type a query — the component debounces 300ms before fetching.
  await act(async () => {
    fireEvent.change(input, { target: { value: "hello" } });
  });

  // Advance past the debounce window and let fetch resolve.
  await act(async () => {
    vi.advanceTimersByTime(350);
    // Flush microtasks
    await Promise.resolve();
    await Promise.resolve();
  });

  // Wait for results to render (selectedIndex becomes addressable).
  await waitFor(() => {
    expect(screen.queryByText("Sample Task")).toBeTruthy();
  });

  return input;
}

describe("GlobalSearch — Enter + IME composition", () => {
  beforeEach(() => {
    sampleResults = sampleResults.slice(0, 1);
    pushMock.mockReset();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { results: sampleResults, counts: { task: 1 } },
          }),
        } as Response)
      )
    );
  });

  // Unmount and drain Radix focus-scope timers while fake timers + this jsdom are
  // still live; otherwise a leftover timer can fire later and throw an uncaught
  // "dispatchEvent … not of type 'Event'" that fails the whole run.
  afterEach(async () => {
    await act(async () => {
      cleanup();
      vi.runOnlyPendingTimers();
    });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does NOT navigate on Enter while IME is composing", async () => {
    const input = await openSearchAndLoadResults();

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    });

    expect(pushMock).not.toHaveBeenCalled();
  });

  it("DOES navigate on Enter when not composing", async () => {
    const input = await openSearchAndLoadResults();

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    });

    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith("/projects/proj-1/tasks/task-1");
  });

  it("shows the state of a task and of a proposal in the color of that state, and the other kinds in gray", async () => {
    const at = new Date().toISOString();
    sampleResults = [
      sampleResults[0],
      { entityType: "task", uuid: "task-2", title: "Task in work", status: "in_progress", projectUuid: "proj-1", updatedAt: at },
      { entityType: "proposal", uuid: "prop-1", title: "A proposal", status: "approved", projectUuid: "proj-1", updatedAt: at },
      { entityType: "project", uuid: "proj-1", title: "A project", status: "active", projectUuid: "proj-1", updatedAt: at },
    ];
    await openSearchAndLoadResults();

    const classes = (state: string) => screen.getByText(state).className.split(" ");
    expect(classes("in_progress")).toEqual(expect.arrayContaining(statusPill("task", "in_progress").split(" ")));
    expect(classes("approved")).toEqual(expect.arrayContaining(statusPill("proposal", "approved").split(" ")));
    expect(classes("active")).toEqual(expect.arrayContaining(["bg-secondary", "text-muted-foreground", "border-border"]));
  });
});
