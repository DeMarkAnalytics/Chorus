// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en.json";
import { ProjectAccessProvider } from "@/contexts/project-access-context";

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(dashboard)/projects/[uuid]/ideas/[ideaUuid]/elaboration-actions", () => ({
  submitElaborationAnswersAction: vi.fn(),
}));

import { ElaborationPanel } from "@/components/elaboration-panel";

const elaboration = {
  summary: { totalQuestions: 1, answeredQuestions: 0, validatedRounds: 0, pendingRound: 1 },
  rounds: [{
    uuid: "r1", roundNumber: 1, status: "pending_answers", isAppended: false,
    questions: [{ uuid: "q1", questionId: "q1", text: "Which levels?", category: "functional", required: true,
      options: [{ id: "a", label: "Three" }, { id: "b", label: "Two" }], answer: null, issue: null }],
  }],
} as never;

function renderAs(level: "viewer" | "editor") {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ProjectAccessProvider accessLevel={level}>
        <ElaborationPanel targetType="idea" targetUuid="i1" elaboration={elaboration} />
      </ProjectAccessProvider>
    </NextIntlClientProvider>,
  );
}

describe("ElaborationPanel — viewer mode", () => {
  it("shows pending questions read-only (no answer options / submit) for a viewer", () => {
    renderAs("viewer");
    expect(screen.getByText(messages.projectAccess.elaborationReadOnly)).toBeTruthy();
    expect(screen.getByText("Which levels?")).toBeTruthy();
    expect(screen.queryByText("Three")).toBeNull();
  });

  it("keeps the answer form for an editor", () => {
    renderAs("editor");
    expect(screen.queryByText(messages.projectAccess.elaborationReadOnly)).toBeNull();
    expect(screen.getByText("Three")).toBeTruthy();
  });
});

describe("ElaborationPanel — Idea round status", () => {
  it("labels a withdrawn Idea round Withdrawn, not Pending answers", () => {
    const withdrawn = { ...(elaboration as object), rounds: [{ ...(elaboration as { rounds: object[] }).rounds[0], status: "withdrawn" }] } as never;
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ProjectAccessProvider accessLevel="editor">
          <ElaborationPanel targetType="idea" targetUuid="i1" elaboration={withdrawn} />
        </ProjectAccessProvider>
      </NextIntlClientProvider>,
    );
    expect(screen.getByText(messages.questions.statusWithdrawn)).toBeTruthy();
    expect(screen.queryByText(messages.elaboration.pendingAnswers)).toBeNull();
  });
});

describe("ElaborationPanel — skipped Idea round", () => {
  it("renders read-only when the legacy status says pending_answers but the stored status is resolved", () => {
    const base = (elaboration as { rounds: object[] }).rounds[0];
    const skipped = { ...(elaboration as object), rounds: [{ ...base, status: "pending_answers", storedStatus: "resolved" }] } as never;
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ProjectAccessProvider accessLevel="editor">
          <ElaborationPanel targetType="idea" targetUuid="i1" elaboration={skipped} />
        </ProjectAccessProvider>
      </NextIntlClientProvider>,
    );
    expect(screen.queryByText("Three")).toBeNull();
    expect(screen.queryByRole("button", { name: messages.elaboration.submitAnswers })).toBeNull();
    expect(screen.queryByText(messages.elaboration.pendingAnswers)).toBeNull();
    expect(screen.getByText(messages.questions.statusResolved)).toBeTruthy();
  });
});

describe("ElaborationPanel — the state of a round", () => {
  const base = (elaboration as { rounds: object[] }).rounds[0];
  const open = (round: object) =>
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ProjectAccessProvider accessLevel="editor">
          <ElaborationPanel targetType="idea" targetUuid="i1" elaboration={{ ...(elaboration as object), rounds: [{ ...base, ...round }] } as never} />
        </ProjectAccessProvider>
      </NextIntlClientProvider>,
    );

  it.each([
    // A person has to answer: yellow. Answered: green. Closed for good: the color of a finished item. Taken back: gray.
    ["pending_answers", messages.elaboration.pendingAnswers, "border-warning-border bg-warning-surface text-warning-text"],
    ["answered", messages.elaboration.statusAnswered, "border-success-border bg-success-surface text-success-text"],
    ["resolved", messages.questions.statusResolved, "border-status-done-border bg-status-done-surface text-status-done-text"],
    ["withdrawn", messages.questions.statusWithdrawn, "border-border bg-secondary text-muted-foreground"],
  ])("shows a round that is %s as the pill '%s' in its color", (status, word, family) => {
    open({ status });

    const pill = screen.getByText(word);
    const classes = pill.className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["rounded-full", "border", ...family.split(" ")]));
    expect(classes.filter((name) => name.startsWith("dark:") || name.includes("#"))).toEqual([]);
  });

  it("marks a follow-up round with a gray square tag: it is a kind of round, not a state", () => {
    open({ isAppended: true });

    const classes = screen.getByText(messages.elaboration.appendedBadge).className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["rounded-sm", "bg-secondary", "text-muted-foreground"]));
    expect(classes).not.toContain("rounded-full");
  });
});
