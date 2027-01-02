// @vitest-environment jsdom
//
// The colors of the graph canvas. A canvas cannot read a CSS variable, so the
// painter reads every color role from <html> when it paints. These tests give
// each role a value of its own, in two themes, and check which value the
// painter used for which part, and that a change of the theme repaints with
// the other values and no new mount.

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { nameIconColors } from "@/lib/icon-colors";
import { computeTreeLayout } from "@/lib/resource-graph-tree-layout";
import type { PresenceEntry } from "@/hooks/use-presence";
import type { AgentPresenceValue, ActiveIdeaSession } from "@/contexts/agent-presence-context";

const presenceEntries = new Map<string, PresenceEntry[]>();
vi.mock("@/hooks/use-presence", () => ({
  usePresence: () => ({ getPresence: (_type: string, id: string) => presenceEntries.get(id) ?? [] }),
}));

const agentPresence = vi.hoisted(() => ({ value: null as AgentPresenceValue | null }));
vi.mock("@/contexts/agent-presence-context", () => ({
  useAgentPresenceOptional: () => agentPresence.value,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

import { MindMapCanvas, type ForceLink, type ForceNode } from "../mindmap-canvas";

// --- Roles with a value of their own in each theme --------------------------

const FAMILIES = [
  "status-open", "status-assigned", "status-in-progress", "status-to-verify", "status-done", "status-closed",
  "success", "warning", "error", "info",
];
const ROLES = [
  "background", "card", "border", "foreground", "secondary", "muted-foreground", "ring",
  "kind-idea", "kind-proposal", "kind-task", "kind-document",
  ...FAMILIES.flatMap((family) => [`${family}-surface`, `${family}-text`, `${family}-border`]),
  ...Array.from({ length: 8 }, (_, index) => [`icon-${index + 1}-surface`, `icon-${index + 1}-text`]).flat(),
];

/** The made-up value of a role: it starts with A in the light theme and with D in the dark one. */
function value(role: string, dark = false): string {
  return `#${dark ? "D" : "A"}${ROLES.indexOf(role).toString(16).padStart(5, "0")}`.toUpperCase();
}

function setTheme(dark: boolean) {
  const root = document.documentElement;
  for (const role of ROLES) root.style.setProperty(`--${role}`, value(role, dark));
  root.classList.toggle("dark", dark);
}

// --- A canvas that writes down what was painted in which color --------------

interface Painted {
  op: "fill" | "stroke" | "fillRect" | "fillText" | "icon";
  fillStyle: string;
  strokeStyle: string;
  shadowColor: string;
  dash: number[];
  text?: string;
}
let painted: Painted[] = [];

function recordingCanvas(): CanvasRenderingContext2D {
  let dash: number[] = [];
  const saved: { dash: number[]; fillStyle: string; strokeStyle: string; shadowColor: string }[] = [];
  const note = (op: Painted["op"], text?: string) => {
    painted.push({ op, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, shadowColor: ctx.shadowColor, dash, text });
  };
  const ctx = {
    setTransform: () => {},
    fillRect: () => note("fillRect"),
    strokeRect: () => note("stroke"),
    save: () => {
      saved.push({ dash, fillStyle: ctx.fillStyle, strokeStyle: ctx.strokeStyle, shadowColor: ctx.shadowColor });
    },
    restore: () => {
      const state = saved.pop();
      if (!state) return;
      dash = state.dash;
      ctx.fillStyle = state.fillStyle;
      ctx.strokeStyle = state.strokeStyle;
      ctx.shadowColor = state.shadowColor;
    },
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    bezierCurveTo: () => {},
    quadraticCurveTo: () => {},
    arcTo: () => {},
    closePath: () => {},
    fill: () => note("fill"),
    // The icons are stroked with a path of their own; everything else without one.
    stroke: (path?: unknown) => note(path ? "icon" : "stroke"),
    arc: () => {},
    fillText: (text: string) => note("fillText", text),
    // Narrow letters: the labels are i18n keys here, and a badge must not cut them.
    measureText: (text: string) => ({ width: text.length * 2 }) as TextMetrics,
    setLineDash: (pattern: number[]) => { dash = pattern; },
    clearRect: () => {},
    drawImage: () => {},
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    globalAlpha: 1,
    shadowColor: "",
    shadowBlur: 0,
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  painted = [];
  presenceEntries.clear();
  agentPresence.value = null;
  vi.restoreAllMocks();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  (window as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
    StubResizeObserver as unknown as typeof ResizeObserver;
  (globalThis as { Path2D: unknown }).Path2D = function (d?: string) {
    return { d };
  } as unknown as typeof Path2D;
  HTMLCanvasElement.prototype.getContext = vi.fn(
    () => recordingCanvas(),
  ) as unknown as HTMLCanvasElement["getContext"];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0) as unknown as number);
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  setTheme(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("dark");
  document.documentElement.removeAttribute("style");
});

const NODES: ForceNode[] = [
  { id: "idea-1", type: "idea", title: "Idea one", status: "building" },
  { id: "proposal-1", type: "proposal", title: "Proposal one", status: "pending", parentId: "idea-1" },
  { id: "task-1", type: "task", title: "Task one", status: "in_progress", parentId: "proposal-1" },
  { id: "task-2", type: "task", title: "Task two", status: "open", parentId: "proposal-1" },
  { id: "doc-1", type: "document", title: "Document one", status: "tech_design", parentId: "proposal-1" },
];
const LINKS: ForceLink[] = [
  { source: "idea-1", target: "proposal-1", kind: "derive" },
  { source: "proposal-1", target: "task-1", kind: "derive" },
  { source: "proposal-1", target: "task-2", kind: "derive" },
  { source: "proposal-1", target: "doc-1", kind: "derive" },
  // Task two also needs task one, and task one is not its parent in the tree: a second prerequisite.
  { source: "task-1", target: "task-2", kind: "depends" },
];

function show(props: Partial<React.ComponentProps<typeof MindMapCanvas>> = {}) {
  return render(
    <MindMapCanvas
      nodes={NODES}
      links={LINKS}
      layout={computeTreeLayout(NODES)}
      selectedId={null}
      onNodeClick={() => {}}
      {...props}
    />,
  );
}

/** The paint steps of the frame that painted last. A frame starts by filling the page. */
function lastFrame(): Painted[] {
  const start = painted.map((step) => step.op).lastIndexOf("fillRect");
  return painted.slice(start);
}

/** The fill and the outline of the badge with this label: the two steps before its text. */
function badge(label: string) {
  const frame = lastFrame();
  const at = frame.findIndex((step) => step.op === "fillText" && step.text === label);
  expect(at, `the label ${label} was painted`).toBeGreaterThan(1);
  return { text: frame[at], before: frame.slice(Math.max(0, at - 2), at) };
}

async function paintedWith(dark: boolean) {
  await waitFor(() => {
    const frame = lastFrame();
    expect(frame[0]?.fillStyle).toBe(value("background", dark));
    expect(frame.some((step) => step.text === "status.inProgress")).toBe(true);
  });
}

describe("MindMapCanvas — colors from the roles", () => {
  it("paints the page, the cards and their texts in the neutral roles", async () => {
    show();
    await paintedWith(false);
    const frame = lastFrame();
    expect(frame[0].fillStyle).toBe(value("background"));
    const title = frame.find((step) => step.text === "Task one")!;
    expect(title.fillStyle).toBe(value("foreground"));
    expect(frame.some((step) => step.op === "fill" && step.fillStyle === value("card"))).toBe(true);
    expect(frame.some((step) => step.op === "stroke" && step.strokeStyle === value("border"))).toBe(true);
  });

  it("paints each of the four kinds in its role, with the icon in the color of the card", async () => {
    show();
    await paintedWith(false);
    const frame = lastFrame();
    for (const kind of ["idea", "proposal", "task", "document"]) {
      const role = value(`kind-${kind}`);
      // The block behind the icon, and the word for the kind above the title.
      expect(frame.some((step) => step.op === "fill" && step.fillStyle === role), kind).toBe(true);
      expect(frame.find((step) => step.text === `graph.nodeType.${kind}`)?.fillStyle, kind).toBe(role);
    }
    const icons = frame.filter((step) => step.op === "icon");
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) expect(icon.strokeStyle).toBe(value("card"));
  });

  it("paints a status as a pill with the fill, the outline and the text of its family", async () => {
    show();
    await paintedWith(false);
    const cases: [string, string][] = [
      ["status.inProgress", "status-in-progress"],
      ["status.open", "status-open"],
      ["status.pendingReview", "warning"],
      ["ideaTracker.badge.building", "info"],
    ];
    for (const [label, family] of cases) {
      const { text, before } = badge(label);
      expect(text.fillStyle, label).toBe(value(`${family}-text`));
      expect(before.map((step) => step.op), label).toEqual(["fill", "stroke"]);
      expect(before[0].fillStyle, label).toBe(value(`${family}-surface`));
      expect(before[1].strokeStyle, label).toBe(value(`${family}-border`));
    }
  });

  it("paints the type of a document as a gray tag without an outline", async () => {
    show();
    await paintedWith(false);
    const { text, before } = badge("documents.typeTechDesign");
    expect(text.fillStyle).toBe(value("muted-foreground"));
    expect(before[1].op).toBe("fill");
    expect(before[1].fillStyle).toBe(value("secondary"));
  });

  it("paints the lines in their roles, and a second prerequisite dashed in the full task color", async () => {
    show();
    await paintedWith(false);
    const lines = lastFrame().filter((step) => step.op === "stroke");
    expect(lines.some((step) => step.strokeStyle === value("muted-foreground") && step.dash.length === 0)).toBe(true);
    const dashed = lines.filter((step) => step.dash.length === 2 && step.dash[0] === 6);
    expect(dashed.length).toBeGreaterThan(0);
    for (const line of dashed) expect(line.strokeStyle).toBe(value("kind-task"));
  });

  it("paints a line between two ideas in the color of an idea", async () => {
    const nodes: ForceNode[] = [
      { id: "idea-1", type: "idea", title: "Idea one", status: "open" },
      { id: "idea-2", type: "idea", title: "Idea two", status: "open", parentId: "idea-1" },
    ];
    show({ nodes, links: [{ source: "idea-1", target: "idea-2", kind: "lineage" }], layout: computeTreeLayout(nodes) });
    await waitFor(() => {
      expect(lastFrame().some((step) => step.op === "stroke" && step.strokeStyle === value("kind-idea"))).toBe(true);
    });
  });

  it("paints the ring of the current search result in the ring role", async () => {
    show({ matchIds: new Set(["task-1"]), currentMatchId: "task-1" });
    await paintedWith(false);
    expect(lastFrame().some((step) => step.op === "stroke" && step.strokeStyle === value("ring"))).toBe(true);
  });

  it("paints the mark of an agent at work in the text role of success, with its number in the color of the card", async () => {
    const session = (sessionUuid: string): ActiveIdeaSession => ({
      sessionUuid,
      ideaUuid: "idea-1",
      agentUuid: "agent-1",
      originConnectionUuid: "connection-1",
      activities: new Set(["activity-1"]),
      agentName: "Codex",
      host: "workstation",
      cwd: "/work/chorus",
      connectionAvailable: true,
      canOpen: true,
    });
    agentPresence.value = {
      activeSessionsByIdea: new Map([["idea-1", [session("session-1"), session("session-2")]]]),
      openChatForActiveSession: vi.fn(),
    } as unknown as AgentPresenceValue;
    show();
    await paintedWith(false);
    const frame = lastFrame();
    const count = frame.findIndex((step) => step.op === "fillText" && step.text === "2");
    expect(count).toBeGreaterThan(0);
    expect(frame[count].fillStyle).toBe(value("card"));
    expect(frame[count - 1].op).toBe("fill");
    expect(frame[count - 1].fillStyle).toBe(value("success-text"));
    expect(frame[count - 1].shadowColor).toBe(value("success-text"));
  });

  it("paints the ring and the name tag of an agent in the color pair of its name", async () => {
    presenceEntries.set("task-1", [{
      agentUuid: "worker-1", agentName: "River", action: "mutate", timestamp: Date.now(),
    }]);
    show();
    await paintedWith(false);
    const pair = nameIconColors("River").variables;
    const surface = value(pair.surface.slice(6, -1));
    const text = value(pair.text.slice(6, -1));
    const frame = lastFrame();
    const name = frame.findIndex((step) => step.op === "fillText" && step.text === "River");
    expect(name).toBeGreaterThan(0);
    expect(frame[name].fillStyle).toBe(text);
    expect(frame[name - 1].op).toBe("fill");
    expect(frame[name - 1].fillStyle).toBe(surface);
    expect(frame.some((step) => step.op === "stroke" && step.strokeStyle === text && step.shadowColor === text)).toBe(true);
  });

  it("repaints in the colors of the other theme when the theme changes, without a new mount", async () => {
    const getContext = HTMLCanvasElement.prototype.getContext as unknown as ReturnType<typeof vi.fn>;
    const { container } = show();
    await paintedWith(false);
    const canvas = container.querySelector("canvas");
    const contexts = getContext.mock.calls.length;

    await act(async () => setTheme(true));
    await paintedWith(true);

    const frame = lastFrame();
    expect(frame.find((step) => step.text === "Task one")?.fillStyle).toBe(value("foreground", true));
    expect(frame.find((step) => step.text === "graph.nodeType.task")?.fillStyle).toBe(value("kind-task", true));
    const { text, before } = badge("status.inProgress");
    expect(text.fillStyle).toBe(value("status-in-progress-text", true));
    expect(before[0].fillStyle).toBe(value("status-in-progress-surface", true));
    expect(before[1].strokeStyle).toBe(value("status-in-progress-border", true));
    // No value of the light theme is left in the frame.
    for (const step of frame) {
      for (const color of [step.fillStyle, step.strokeStyle]) {
        if (color) expect(color.startsWith("#D"), `${step.op} ${step.text ?? ""} ${color}`).toBe(true);
      }
    }
    expect(container.querySelector("canvas")).toBe(canvas);
    expect(getContext.mock.calls.length).toBeGreaterThanOrEqual(contexts);
  });
});
