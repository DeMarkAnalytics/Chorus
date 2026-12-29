// The real SceneCanvas of the extracted tree, with the roster placed the way pixel-canvas-widget.tsx places it.
import { createRoot, type Root } from "react-dom/client";
import { SceneCanvas } from "@/components/iso/scene-canvas";
import { assignHomeSlots, placeAgents, type PlacedAgent } from "@/lib/pixel-scene-layout";
import { layoutCapacity, buildLayout, roomCapacity, slotsInUse } from "@/lib/iso/layout";
import { characterHeightPx, fitScene } from "@/lib/iso/scene";
import { PX_PER_M } from "@/lib/iso/projection";
import type { AgentActivity } from "@/lib/agent-activity";

const labels = { desks: "DESKS", waiting: "WAITING", library: "LIBRARY", whiteboards: "WHITEBOARDS", arcade: "ARCADE" };
let root: Root | undefined;
let placed: PlacedAgent[] = [];
let box = { fill: true };
const place = (agents: [string, AgentActivity][]) => {
  const list = agents.map(([name, activity]) => ({ key: `k-${name}`, name, activity }));
  const keys = list.map((a) => a.key);
  return placeAgents(list, assignHomeSlots(keys, new Map(), layoutCapacity(keys.length)));
};
const draw = (selected: string[]) =>
  root!.render(<SceneCanvas agents={placed} countText="" labels={labels} fill={box.fill} selectedKeys={selected.map((n) => `k-${n}`)} onAgentsSelect={(k) => ((window as any).picked = k)} onFallback={(r, e) => ((window as any).fallback = [r, String(e)])} />);
// agents: [name, activity][]; w/h: CSS px of the box; fill: full size (box has the height) or normal (max height h).
(window as any).mount = (agents: [string, AgentActivity][], w: number, h: number, fill: boolean, selected: string[] = []) => {
  placed = place(agents);
  box = { fill };
  const host = document.getElementById("host")!;
  host.style.width = `${w}px`;
  host.style.height = fill ? `${h}px` : "";
  host.style.maxHeight = fill ? "" : `${h}px`;
  root ??= createRoot(host);
  draw(selected);
  return placed.map((a) => [a.name, a.zone, a.home]);
};
// Same roster object, other selection: the waiting agents are not asked again.
(window as any).select = (selected: string[]) => draw(selected);
(window as any).fit = (agents: [string, AgentActivity][], w: number, h?: number) => {
  const p = place(agents);
  const layout = buildLayout(0, roomCapacity(p.length, slotsInUse(p)));
  const view = fitScene(layout.bounds, w, layout.floors, h);
  const scale = view.camera.pxPerM / PX_PER_M;
  return { w: view.width, h: view.height, scale, agent: characterHeightPx(scale) };
};
