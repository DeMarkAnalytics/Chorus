// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PixelCanvas } from "@/components/pixel-canvas";
import { resolveActivity, type AgentLifecycleSignals } from "@/lib/agent-activity";
import { AISLE_X, ROOM_DIVIDERS, SCENE_H, SCENE_W, ZONES, placeAgents, slotRect } from "@/lib/pixel-scene-layout";
import { SceneMotion } from "@/lib/pixel-scene-motion";

const { drawAgent } = vi.hoisted(() => ({ drawAgent: vi.fn() }));
vi.mock("@/lib/pixel-scene-art", () => ({
  drawAgent,
  drawAgentLabel: (_ctx: CanvasRenderingContext2D, { slot }: { slot: { x: number; y: number } }) =>
    ({ x: slot.x - 2.5, y: slot.y - 25, w: 5, h: 7 }),
  drawAgentSelection: vi.fn(),
  drawSceneBackground: vi.fn(),
  drawTopBar: vi.fn(),
}));

const labels = { desks: "Desks", library: "Library", whiteboards: "Whiteboards", arcade: "Arcade" };
const now = new Date("2026-12-08T12:00:00Z");
const task = { type: "task", uuid: "task-1" } as const;
const idea = { type: "idea", uuid: "idea-1" } as const;
const homes = new Map([["one", 0]]);

let time: number;
let frame: FrameRequestCallback;
let reducedMotion: boolean;

beforeEach(() => {
  time = 0;
  reducedMotion = false;
  drawAgent.mockClear();
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("matchMedia", () => ({
    matches: reducedMotion,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function advance(ms: number) {
  time += ms;
  act(() => frame(time));
}

function agents(lifecycle: AgentLifecycleSignals, reported?: "researching") {
  const activity = resolveActivity({ lifecycle, now, reported: reported && { activity: reported, reportedAt: now } });
  return placeAgents([{ key: "one", name: "One", ...activity }], homes);
}

function latestSprite() {
  return drawAgent.mock.lastCall?.[1];
}

describe("PixelCanvas motion", () => {
  it("walks on successive frames between all five resolved zones, then draws the arrival pose", () => {
    const onAgentSelect = vi.fn();
    const props = { projectName: "Project", countText: "1 agent", labels, onAgentSelect };
    const { rerender } = render(<PixelCanvas {...props} agents={agents({})} />);
    expect(latestSprite()).toMatchObject({ activity: "idle", slot: ZONES.arcade.slots[0] });

    const transitions = [
      agents({ workingTasks: [task] }),
      agents({ workingTasks: [task], waitingOnHuman: [{ on: "human", entity: task }] }),
      agents({ workingTasks: [task] }, "researching"),
      agents({ planning: [idea] }),
      agents({}),
    ];

    const canvas = screen.getByTestId("pixel-canvas");
    // The logical canvas is scaled in the modal.
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
      { left: 40, top: 20, width: SCENE_W * 1.5, height: SCENE_H * 1.5 } as DOMRect,
    );
    for (const destination of transitions) {
      const target = destination[0];
      const previous = latestSprite().slot;
      rerender(<PixelCanvas {...props} agents={destination} />);
      advance(16);
      expect(latestSprite().step).toBe(0);
      expect(latestSprite().slot).not.toEqual(target.slot);
      expect(Math.abs(latestSprite().slot.x - previous.x)).toBeLessThan(5);
      advance(100);
      expect(latestSprite().step).toBe(1);

      const { x, y } = latestSprite().slot;
      fireEvent.click(canvas, { clientX: 40 + x * 1.5, clientY: 20 + (y - 9) * 1.5 });
      expect(onAgentSelect).toHaveBeenLastCalledWith("one");
      onAgentSelect.mockClear();

      advance(4_000);
      expect(latestSprite()).toMatchObject({ activity: target.activity, zone: target.zone, slot: target.slot });
      expect(latestSprite().step).toBeUndefined();
    }
  });

  it("uses the aisle behind the occupied workstation row", () => {
    const homes = new Map([["one", 0], ["two", 1], ["three", 2], ["four", 3]]);
    const occupants = ["two", "three", "four"].map((key) => ({
      key, name: key, activity: "working" as const,
    }));
    const before = placeAgents([{ key: "one", name: "One", activity: "idle" }, ...occupants], homes);
    const after = placeAgents([{ key: "one", name: "One", activity: "working" }, ...occupants], homes);
    const props = { projectName: "Project", countText: "4 agents", labels };
    const { rerender } = render(<PixelCanvas {...props} agents={before} />);
    rerender(<PixelCanvas {...props} agents={after} />);
    for (let i = 0; i < 180; i++) {
      drawAgent.mockClear();
      advance(16);
      const sprites = drawAgent.mock.calls.map(([, sprite]) => sprite);
      const moving = sprites.find((sprite) => sprite.key === "one");
      if (!moving) continue; // settled, so this frame did not repaint
      const mover = slotRect(moving.slot);
      for (const occupant of sprites.filter((sprite) => sprite.key !== "one")) {
        const seat = slotRect(occupant.slot);
        expect(mover.x < seat.x + seat.w && mover.x + mover.w > seat.x &&
          mover.y < seat.y + seat.h && mover.y + mover.h > seat.y).toBe(false);
      }
    }
  });

  it("keeps second-row departures indoors until the sprite reaches the aisle", () => {
    const homes = new Map([["one", 15]]);
    const motion = new SceneMotion();
    const person = { key: "one", name: "One" };
    for (const activity of ["researching", "planning"] as const) {
      motion.update(placeAgents([{ ...person, activity }], homes), 0, true);
      motion.frame(0);
      motion.update(placeAgents([{ ...person, activity: "working" }], homes), 0, false);
      for (let ms = 0; ms < 3200; ms += 16) {
        const [sprite] = motion.frame(ms);
        const body = slotRect(sprite.slot);
        if (body.x + body.w <= AISLE_X + 11) continue;
        for (const y of ROOM_DIVIDERS) {
          expect(body.y < y + 3 && body.y + body.h > y).toBe(false);
        }
      }
    }
  });

  it("does not let the unused width of a stationary label intercept a click on a walking sprite", () => {
    const homes = new Map([["one", 0], ["two", 5]]);
    const person = { key: "one", name: "One" };
    const neighbor = { key: "two", name: "B", activity: "planning" as const };
    const onAgentSelect = vi.fn();
    const props = { projectName: "Project", countText: "2 agents", labels, onAgentSelect };
    const before = placeAgents([{ ...person, activity: "working" }, neighbor], homes);
    const after = placeAgents([{ ...person, activity: "planning" }, neighbor], homes);
    const { rerender } = render(<PixelCanvas {...props} agents={before} />);
    const canvas = screen.getByTestId("pixel-canvas");
    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: SCENE_W, height: SCENE_H } as DOMRect);
    rerender(<PixelCanvas {...props} agents={after} />);
    advance(1696);
    fireEvent.click(canvas, { clientX: 290, clientY: 184 });
    expect(onAgentSelect).toHaveBeenLastCalledWith("one");
    fireEvent.click(canvas, { clientX: 298, clientY: 184 });
    expect(onAgentSelect).toHaveBeenLastCalledWith("two");
  });

  it.each([
    { activity: "planning", first: 0, second: 5 },
    { activity: "researching", first: 9, second: 10 },
  ] as const)("passes clear of an occupied second row while $activity", ({ activity, first, second }) => {
    const homes = new Map([["one", first], ["two", second]]);
    const motion = new SceneMotion();
    const person = { key: "one", name: "One" };
    const neighbor = { key: "two", name: "B", activity };
    motion.update(placeAgents([{ ...person, activity: "working" }, neighbor], homes), 0, true);
    motion.frame(0);
    motion.update(placeAgents([{ ...person, activity }, neighbor], homes), 0, false);
    for (let time = 16; time < 4000; time += 16) {
      const sprites = motion.frame(time);
      const mover = slotRect(sprites.find((sprite) => sprite.key === person.key)!.slot);
      const occupant = slotRect(sprites.find((sprite) => sprite.key === neighbor.key)!.slot);
      expect(mover.x < occupant.x + occupant.w && mover.x + mover.w > occupant.x &&
        mover.y < occupant.y + occupant.h && mover.y + mover.h > occupant.y).toBe(false);
    }
  });

  it("starts a redirected walk at the painted position and drops a departing agent immediately", () => {
    const props = { projectName: "Project", countText: "1 agent", labels };
    const { rerender } = render(<PixelCanvas {...props} agents={agents({})} />);
    rerender(<PixelCanvas {...props} agents={agents({ workingTasks: [task] })} />);
    advance(400);
    const midpoint = latestSprite().slot;
    rerender(<PixelCanvas {...props} agents={agents({ planning: [idea] })} />);
    advance(1);
    expect(latestSprite().slot).toEqual(midpoint);
    drawAgent.mockClear();
    rerender(<PixelCanvas {...props} agents={[]} />);
    advance(16);
    expect(drawAgent).not.toHaveBeenCalled();
  });

  it("places the destination immediately with reduced motion", () => {
    reducedMotion = true;
    const props = { projectName: "Project", countText: "1 agent", labels };
    const { rerender } = render(<PixelCanvas {...props} agents={agents({})} />);
    rerender(<PixelCanvas {...props} agents={agents({ workingTasks: [task] })} />);
    advance(16);
    expect(latestSprite().slot).toEqual(ZONES.workstation.slots[0]);
    expect(latestSprite().step).toBeUndefined();
  });
});
