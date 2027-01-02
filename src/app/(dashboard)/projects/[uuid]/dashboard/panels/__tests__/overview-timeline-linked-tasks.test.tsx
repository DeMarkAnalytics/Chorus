// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../../messages/en.json";

vi.mock("../actions", () => ({
  getElaborationAction: vi.fn().mockResolvedValue({ success: false, error: "n/a" }),
}));

import { OverviewTimeline } from "../overview-timeline";
import type { ProposalData } from "../proposal-view";

afterEach(cleanup);

const baseIdea = {
  uuid: "idea-1",
  title: "Idea",
  content: null,
  status: "elaborated",
  elaborationStatus: "resolved",
  createdBy: null,
  createdAt: "2026-11-01T00:00:00Z",
  derivedStatus: "in_progress",
  badgeHint: "building",
};
const linkedTask = { uuid: "q1", title: "Quick fix", status: "in_progress", commentCount: 0 };

function activeLabel() {
  const t = en.ideaTracker.panel.timeline;
  for (const label of [t.ideaCreated, t.elaboration, t.proposal, t.tasksProgress]) {
    const span = screen.getByText(label, { selector: "span" });
    if (span.className.includes("text-primary")) return label;
  }
  return null;
}

function renderTimeline(props: {
  idea?: Partial<typeof baseIdea>;
  proposals?: ProposalData[];
  tasks?: (typeof linkedTask)[];
  hasLinkedTasks?: boolean;
}) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <OverviewTimeline
        idea={{ ...baseIdea, ...props.idea }}
        proposals={props.proposals ?? []}
        tasks={props.tasks ?? []}
        hasLinkedTasks={props.hasLinkedTasks}
        onSelectTask={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
}

describe("OverviewTimeline — directly linked Quick Tasks", () => {
  it("an elaborated idea with no proposal but linked tasks is in the execution phase", () => {
    renderTimeline({ tasks: [linkedTask], hasLinkedTasks: true });
    expect(activeLabel()).toBe(en.ideaTracker.panel.timeline.tasksProgress);
    // The active node auto-expands and lists the linked task.
    expect(screen.getByText("Quick fix")).toBeTruthy();
  });

  it("an open idea with linked tasks is also in execution (status-independent)", () => {
    renderTimeline({ idea: { status: "open", elaborationStatus: undefined }, tasks: [linkedTask], hasLinkedTasks: true });
    expect(activeLabel()).toBe(en.ideaTracker.panel.timeline.tasksProgress);
  });

  it("pending elaboration answers take precedence over linked tasks", () => {
    renderTimeline({
      idea: { status: "elaborating", elaborationStatus: "pending_answers" },
      tasks: [linkedTask],
      hasLinkedTasks: true,
    });
    expect(activeLabel()).toBe(en.ideaTracker.panel.timeline.elaboration);
  });

  it("a pending proposal takes precedence over linked tasks", () => {
    renderTimeline({
      proposals: [{ uuid: "p1", status: "pending" } as unknown as ProposalData],
      tasks: [linkedTask],
      hasLinkedTasks: true,
    });
    expect(activeLabel()).toBe(en.ideaTracker.panel.timeline.proposal);
  });

  it("without linked tasks an elaborated idea with no proposal stays in elaboration (unchanged)", () => {
    renderTimeline({});
    expect(activeLabel()).toBe(en.ideaTracker.panel.timeline.elaboration);
  });
});

describe("OverviewTimeline — colors", () => {
  const task = (uuid: string, status: string) => ({ ...linkedTask, uuid, title: `Task ${uuid}`, status });

  it("draws each part of the task bar in the color of its status, on the gray track", () => {
    renderTimeline({
      tasks: [task("a", "done"), task("b", "done"), task("c", "in_progress"), task("d", "to_verify"), task("e", "open")],
      hasLinkedTasks: true,
    });

    const parts = ["done", "in-progress", "to-verify"].map((part) => screen.getByTestId(`task-bar-${part}`));
    expect(parts.map((part) => [part.className.split(" ").filter((name) => name.startsWith("bg-")), part.style.width])).toEqual([
      [["bg-status-done-text"], "40%"],
      [["bg-status-in-progress-text"], "20%"],
      [["bg-status-to-verify-text"], "20%"],
    ]);
    // Only the width is set on the part itself: the color comes from the role.
    for (const part of parts) expect(part.getAttribute("style")).toBe(`width: ${part.style.width};`);
    expect(parts[0].parentElement!.className.split(" ")).toContain("bg-secondary");
  });

  it("marks a finished step in the color of a finished item and the running step in the main color", () => {
    renderTimeline({ tasks: [linkedTask], hasLinkedTasks: true });

    const finished = document.querySelectorAll(".bg-status-done-surface > svg.text-status-done-text");
    const running = document.querySelectorAll(".bg-primary > svg.fill-primary-foreground.text-primary-foreground");
    expect(running).toHaveLength(1);
    expect(finished.length + running.length + document.querySelectorAll(".border-dashed.border-border").length).toBe(4);
    expect(finished.length).toBeGreaterThan(0);
  });
});
