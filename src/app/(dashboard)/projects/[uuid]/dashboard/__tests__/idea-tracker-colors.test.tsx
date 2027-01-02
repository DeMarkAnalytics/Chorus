// @vitest-environment jsdom
// The idea tracker says each state and each kind with the color of its role: the pill of an idea, the dot of a group,
// and the tiles, the bar and the dots of the statistics.
import "@testing-library/jest-dom/vitest";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => undefined }));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/app/(dashboard)/projects/[uuid]/references-actions", () => ({ listReferencesAction: vi.fn() }));

import { IdeaCard, type IdeaCardItem } from "../idea-card";
import { IdeaStatusGroup } from "../idea-status-group";
import { IdeaTrackerStats } from "../idea-tracker-stats";
import { DERIVED_STATUS_COLORS, getTaskStatusDotColor } from "../utils";

afterEach(cleanup);

const show = (ui: React.ReactNode) => render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">{ui}</NextIntlClientProvider>);
const idea = (over: Partial<IdeaCardItem> = {}) => ({
  uuid: "idea-1", title: "Pricing page", status: "open", derivedStatus: "todo", badgeHint: "open", createdAt: "2026-12-27T00:00:00.000Z",
  parentUuid: null, childCount: 0, isContainer: false, referenceCount: 0, ...over,
}) as IdeaCardItem;

const NEUTRAL = ["bg-secondary", "text-muted-foreground", "border-border"];
const AGENT_WORKS = ["bg-info-surface", "text-info-text", "border-info-border"];
const PERSON_ACTS = ["bg-warning-surface", "text-warning-text", "border-warning-border"];
const DONE = ["bg-status-done-surface", "text-status-done-text", "border-status-done-border"];
const CLOSED = ["bg-status-closed-surface", "text-status-closed-text", "border-status-closed-border"];

describe("state of an idea on its row", () => {
  it.each([
    ["open", "Open", NEUTRAL],
    ["researching", "Researching", AGENT_WORKS],
    ["planning", "Planning", AGENT_WORKS],
    ["building", "Building", AGENT_WORKS],
    ["answer_questions", "Answer questions", PERSON_ACTS],
    ["review_proposal", "Review proposal", PERSON_ACTS],
    ["verify_work", "Verify work", PERSON_ACTS],
    ["done", "Done", DONE],
    ["closed", "Closed", CLOSED],
  ] as const)("%s is a round pill with the surface, the text and the outline of its role", (badgeHint, word, roles) => {
    show(<IdeaCard idea={idea({ badgeHint })} />);
    const pill = screen.getByText(word);
    expect(pill).toHaveClass("rounded-full", "border", ...roles);
    // The outline is part of a state, and a state has one fill: the gray of a type is not under it.
    expect(pill).not.toHaveClass("border-transparent");
    if (roles !== NEUTRAL) expect(pill).not.toHaveClass("bg-secondary");
  });

  it("has no pill without a state", () => {
    const { container } = show(<IdeaCard idea={idea({ badgeHint: null })} />);
    expect(container.querySelector(".rounded-full")).toBeNull();
  });
});

describe("dot of a group of ideas", () => {
  it.each([
    ["human_conduct_required", "bg-warning-text"],
    ["in_progress", "bg-info-text"],
    ["done", "bg-status-done-text"],
  ])("%s is filled with the text color of its state", (status, fill) => {
    show(<IdeaStatusGroup status={status} ideas={[]} />);
    const dot = screen.getByTestId(`idea-group-dot-${status}`);
    expect(dot).toHaveClass(fill);
    expect(dot.className).not.toMatch(/\bborder/);
    expect(dot.getAttribute("style")).toBeNull();
  });

  it.each(["todo", "a status of tomorrow"])("%s is a gray ring", (status) => {
    show(<IdeaStatusGroup status={status} ideas={[]} />);
    const dot = screen.getByTestId(`idea-group-dot-${status}`);
    expect(dot).toHaveClass("border-[1.5px]", "border-muted-foreground");
    expect(dot.className).not.toMatch(/\bbg-/);
  });
});

describe("heading of a group of ideas", () => {
  // A text role with an opacity is weaker than the role: "muted-foreground/60" was under 4.5 to 1.
  const weakened = (element: HTMLElement) => element.className.split(" ").filter((name) => /(?:^|:)text-[a-z-]+\/|(?:^|:)opacity-/.test(name));

  it("has the usual text color when the group has ideas", () => {
    show(<IdeaStatusGroup status="in_progress" ideas={[idea()]} />);
    const heading = screen.getByText(en.ideaTracker.status.inProgress);
    expect(heading).toHaveClass("text-foreground");
    expect(weakened(heading)).toEqual([]);
  });

  it("has the full gray of secondary text when the group is empty", () => {
    show(<IdeaStatusGroup status="done" ideas={[]} />);
    const heading = screen.getByText(en.ideaTracker.status.done);
    expect(heading).toHaveClass("text-muted-foreground");
    expect(heading).not.toHaveClass("text-foreground");
    expect(weakened(heading)).toEqual([]);
    // The number beside it is secondary text too.
    expect(weakened(heading.nextElementSibling as HTMLElement)).toEqual([]);
  });
});

describe("colors of a group and of a task as class names", () => {
  it("gives the four groups the pill of their state", () => {
    expect(DERIVED_STATUS_COLORS.todo.split(" ")).toEqual(NEUTRAL);
    expect(DERIVED_STATUS_COLORS.in_progress.split(" ")).toEqual(AGENT_WORKS);
    expect(DERIVED_STATUS_COLORS.human_conduct_required.split(" ")).toEqual(PERSON_ACTS);
    expect(DERIVED_STATUS_COLORS.done.split(" ")).toEqual(DONE);
  });

  it.each([
    ["open", "bg-status-open-text"],
    ["assigned", "bg-status-assigned-text"],
    ["in_progress", "bg-status-in-progress-text"],
    ["to_verify", "bg-status-to-verify-text"],
    ["done", "bg-status-done-text"],
    ["closed", "bg-status-closed-text"],
    ["a status of tomorrow", "bg-muted-foreground"],
    ["constructor", "bg-muted-foreground"],
  ])("gives the dot of a task that is %s the text color of its status", (status, fill) => {
    expect(getTaskStatusDotColor(status)).toBe(fill);
  });
});

describe("statistics of a project", () => {
  const stats = {
    ideas: { total: 4, open: 1 },
    tasks: { total: 10, inProgress: 2, todo: 3, toVerify: 1, done: 4 },
    proposals: { total: 2, pending: 1 },
    documents: { total: 5 },
  };
  const activity = (targetType: string, index: number) => ({
    uuid: `activity-${index}`, action: "created", targetType, actorType: "user", actorName: "Dana Reyes", createdAt: new Date().toISOString(),
  });
  const showStats = (targetTypes: string[] = []) =>
    show(<IdeaTrackerStats projectUuid="project" initialData={{ stats, recentActivities: targetTypes.map(activity) }} />);

  it.each([
    ["Total Ideas", "text-kind-idea"],
    ["Total Tasks", "text-kind-task"],
    ["Total Proposals", "text-kind-proposal"],
    ["Total Documents", "text-kind-document"],
  ])("shows the icon of \"%s\" in the color of its kind on a gray tile", (label, kind) => {
    showStats();
    const card = screen.getByText(label).closest<HTMLElement>("[data-slot=card]")!;
    const icon = card.querySelector("svg")!;
    expect(icon).toHaveClass(kind);
    expect(icon.parentElement).toHaveClass("bg-secondary");
  });

  it("shows the number of tasks at work with the colors of success", () => {
    showStats();
    expect(screen.getByText("2 active")).toHaveClass("bg-success-surface", "text-success-text");
  });

  it.each([
    ["todo", "bg-status-open-text", "30%"],
    ["inProgress", "bg-status-in-progress-text", "20%"],
    ["toVerify", "bg-status-to-verify-text", "10%"],
    ["done", "bg-status-done-text", "40%"],
  ])("gives the part %s of the bar the text color of its status, and the same color in the legend", (key, fill, width) => {
    showStats();
    const part = screen.getByTestId(`pipeline-part-${key}`);
    expect(part).toHaveClass(fill);
    // Only the width is typed in: the color comes from the class.
    expect(part.getAttribute("style")).toBe(`width: ${width};`);
    const legend = [...part.parentElement!.nextElementSibling!.children].map((item) => item.firstElementChild!.className);
    expect(legend.filter((className) => className.split(" ").includes(fill))).toHaveLength(1);
  });

  it("keeps the order of the legend: to do, in progress, to verify, done", () => {
    showStats();
    const legend = screen.getByTestId("pipeline-part-todo").parentElement!.nextElementSibling!;
    expect([...legend.children].map((item) => item.textContent)).toEqual(["To Do: 3", "In Progress: 2", "To Verify: 1", "Done: 4"]);
    expect([...legend.children].map((item) => item.firstElementChild!.className.split(" ").at(-1))).toEqual([
      "bg-status-open-text", "bg-status-in-progress-text", "bg-status-to-verify-text", "bg-status-done-text",
    ]);
  });

  it("gives the dot of an activity the color of the kind it is about, and gray for any other kind", () => {
    const { container } = showStats(["idea", "task", "proposal", "document", "project"]);
    const dots = [...container.querySelectorAll(".h-2.w-2.rounded-full")].map((dot) => dot.className.split(" ").at(-1));
    expect(dots).toEqual(["bg-kind-idea", "bg-kind-task", "bg-kind-proposal", "bg-kind-document", "bg-muted-foreground"]);
  });
});
