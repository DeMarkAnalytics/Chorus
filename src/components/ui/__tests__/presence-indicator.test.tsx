// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { nameIconColors } from "@/lib/icon-colors";

const { getPresence } = vi.hoisted(() => ({ getPresence: vi.fn() }));
vi.mock("@/hooks/use-presence", () => ({ usePresence: () => ({ getPresence }) }));

import { PresenceIndicator } from "../presence-indicator";

const agent = (agentName: string, action = "view") => ({ agentUuid: agentName, agentName, action });
const card = (...entries: ReturnType<typeof agent>[]) => {
  getPresence.mockReturnValue(entries);
  return render(<PresenceIndicator entityType="task" entityUuid="t1"><p>Card</p></PresenceIndicator>).container.firstElementChild!;
};

it("gives the outline and the name tag the pair of the agent's name", () => {
  const { surface, text, outline } = nameIconColors("Scout");
  expect(card(agent("Scout"))).toHaveClass("outline-2", "outline-dashed", outline);
  expect(screen.getByText("Scout")).toHaveClass(surface, text);
});

it("shows the agent that changes something first, with a solid line", () => {
  expect(card(agent("Scout"), agent("Atlas", "mutate"))).toHaveClass("outline-solid", nameIconColors("Atlas").outline);
});

it("counts further agents in a neutral badge", () => {
  card(agent("A"), agent("B"), agent("C"), agent("D"), agent("E"));
  expect(screen.getByText("+2")).toHaveClass("bg-secondary", "text-muted-foreground");
});

it("has no outline when nobody is there", () => {
  expect(card().className).toBe("relative");
});
