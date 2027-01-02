// @vitest-environment jsdom
//
// The Activity page names "No design needed" on a proposal and its Undo, and shows the reason of the first.
// Both were shown as "updated" before. Text comes from the real message files.

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { createTranslator } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({ activities: vi.fn(), translator: { t: null as unknown } }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => mocks.translator.t }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findMany: async () => [{ uuid: "person", name: "Bill W", avatarSeed: null }] },
    agent: { findMany: async () => [] },
  },
}));
vi.mock("@/services/activity.service", () => ({ listActivities: mocks.activities }));
vi.mock("../../access-guard", () => ({ requireProjectPageAccess: async () => ({ auth: { companyUuid: "company", actorUuid: "viewer" } }) }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: () => <span /> }));

import ActivityPage from "../page";

const REASON = "Copy change only, no screen is added or moved.";
const activity = (uuid: string, action: string, value: unknown = null) => ({
  uuid, action, value, actorUuid: "person", actorType: "user", targetType: "proposal", targetUuid: "proposal", createdAt: new Date(),
});

async function renderPage(locale: string, messages: typeof en, activities: ReturnType<typeof activity>[]) {
  const errors: unknown[] = [];
  mocks.translator.t = createTranslator({ locale, messages, onError: (error) => errors.push(error) });
  mocks.activities.mockResolvedValue({ activities });
  const view = render(await ActivityPage({ params: Promise.resolve({ uuid: "project" }) }));
  return { ...view, errors };
}

/** The row's sentence ("who did what to which kind of thing") and the line under it. */
function row(container: HTMLElement, index: number) {
  const card = container.querySelectorAll<HTMLElement>('[data-slot="card"]')[index];
  const sentence = [...card.querySelectorAll("span")].filter((span) => span.parentElement?.className.includes("text-sm")).map((span) => span.textContent);
  return { card, sentence, detail: card.querySelector("p")?.textContent ?? null, action: card.querySelectorAll("span")[2] };
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe.each(Object.entries({ en, zh, ja, ko }))("%s Activity page: design waivers", (locale, raw) => {
  const messages = raw as typeof en;
  const text = messages.activity;

  it("names a waived design with its reason, and a removed waiver", async () => {
    const { container, errors } = await renderPage(locale, messages, [
      activity("waived", "design_waived", { reason: REASON }),
      activity("removed", "design_waiver_removed"),
    ]);

    const waived = row(container, 0);
    expect(waived.sentence).toEqual(["Bill W", text.actionDesignWaived, text.entityProposal]);
    expect(waived.detail).toBe(text.designWaiverReason.replace("{reason}", REASON));

    const removed = row(container, 1);
    expect(removed.sentence).toEqual(["Bill W", text.actionDesignWaiverRemoved, text.entityProposal]);
    expect(removed.detail).toBeNull();

    // Neither is the generic "updated" any more, and the two read differently.
    expect(screen.queryByText(text.actionUpdated)).toBeNull();
    expect(text.actionDesignWaived).not.toBe(text.actionDesignWaiverRemoved);
    expect(errors).toEqual([]);
  });
});

describe.each(Object.entries({ en, zh, ja, ko }))("%s Activity page: failed design snapshots", (locale, raw) => {
  const messages = raw as typeof en;
  const text = messages.activity;

  it("says a snapshot failed and names the designs, not \"updated\"", async () => {
    const failure = (title: string | null) => ({ linkUuid: "l", title, code: "timeout", message: "OpenPencil timed out" });
    const { container, errors } = await renderPage(locale, messages, [
      activity("failed", "design_snapshot_failed", { trigger: "proposal_submit", failures: [failure("Card details"), failure(null), failure("Confirmation")] }),
      activity("untitled", "design_snapshot_failed", { trigger: "proposal_approve", failures: [failure(null)] }),
      activity("malformed", "design_snapshot_failed", { failures: "x" }),
    ]);
    for (const index of [0, 1, 2]) {
      expect(row(container, index).sentence).toEqual(["Bill W", text.actionDesignSnapshotFailed, text.entityProposal]);
    }
    expect(row(container, 0).detail).toBe(text.designSnapshotFailures.replace("{designs}", "Card details, Confirmation"));
    expect(row(container, 1).detail).toBeNull();
    expect(row(container, 2).detail).toBeNull();
    expect(row(container, 0).action.className).toMatch(/^text-\S+ dark:text-\S+$/);
    expect(screen.queryByText(text.actionUpdated)).toBeNull();
    expect(errors).toEqual([]);
  });
});

describe.each(Object.entries({ en, zh, ja, ko }))("%s Activity page: blocked tasks", (locale, raw) => {
  const messages = raw as typeof en;
  const text = messages.activity;

  it("names each change of the flag, with its reason, the reached end time or the merge", async () => {
    const onTask = (uuid: string, action: string, value: unknown) => ({ ...activity(uuid, action, value), targetType: "task" });
    const { container, errors } = await renderPage(locale, messages, [
      onTask("set", "blocked", { reason: REASON, waitingOn: null, until: null }),
      onTask("changed", "block_changed", { reason: REASON, waitingOn: null, until: null }),
      onTask("cleared", "unblocked", { reason: "manual", previousReason: REASON }),
      onTask("ended", "unblocked", { reason: "end_time", previousReason: REASON }),
      onTask("merged", "unblocked", { reason: "pull_request_merged", pullRequest: "acme/web#12", previousReason: REASON }),
    ]);
    const reason = text.taskHandoffReason.replace("{reason}", REASON);
    expect([0, 1, 2, 3, 4].map((index) => [row(container, index).sentence[1], row(container, index).detail])).toEqual([
      [text.actionBlocked, reason],
      [text.actionBlockChanged, reason],
      [text.actionUnblocked, null],
      [text.actionUnblocked, text.taskUnblockedAtEndTime],
      [text.actionUnblocked, text.taskUnblockedByMerge.replace("{pullRequest}", "acme/web#12")],
    ]);
    expect(errors).toEqual([]);
  });
});

describe("Activity page: design waivers", () => {
  it("has its own wording in each language", () => {
    for (const key of ["actionDesignWaived", "actionDesignWaiverRemoved", "actionDesignSnapshotFailed", "designSnapshotFailures"] as const) {
      expect(new Set([en, zh, ja, ko].map((messages) => messages.activity[key])).size).toBe(4);
    }
    // "Reason" is the same word in Chinese and Japanese; none of the three is left in English.
    for (const messages of [zh, ja, ko]) expect(messages.activity.designWaiverReason).not.toBe(en.activity.designWaiverReason);
  });

  it("keeps the row's layout: one cut-off line under the sentence, in the same style as a title", async () => {
    const { container } = await renderPage("en", en, [
      activity("waived", "design_waived", { reason: `${REASON}\nSecond line. ${"x".repeat(1900)}` }),
      activity("titled", "created", { title: "Export wizard" }),
    ]);
    const waived = row(container, 0);
    const titled = row(container, 1);
    expect(waived.card.querySelectorAll("p")).toHaveLength(1);
    expect(waived.card.querySelector("p")!.className).toBe(titled.card.querySelector("p")!.className);
    expect(waived.card.querySelector("p")!.className).toContain("truncate");
    // The cut needs a parent as wide as the card; the whole reason stays readable on hover.
    expect(waived.card.querySelector("p")!.parentElement!.className).toContain("w-full");
    expect(waived.card.querySelector("p")!.title).toBe(waived.detail);
    expect(waived.detail).toContain("Second line.");
    expect(titled.detail).toBe("Export wizard");
    // Both colours have a dark variant.
    expect(waived.action.className).toMatch(/^text-\S+ dark:text-\S+$/);
  });

  it("shows no reason line when the stored waiver has none, and never the reason of another action", async () => {
    const { container } = await renderPage("en", en, [
      activity("empty", "design_waived", { reason: "" }),
      activity("none", "design_waived"),
      activity("not-text", "design_waived", { reason: 7 }),
      activity("other", "updated", { reason: "not a waiver" }),
      activity("removed", "design_waiver_removed", { reason: "left over" }),
    ]);
    for (const index of [0, 1, 2, 3, 4]) expect(row(container, index).detail).toBeNull();
    expect(row(container, 0).sentence[1]).toBe(en.activity.actionDesignWaived);
    expect(row(container, 3).sentence[1]).toBe(en.activity.actionUpdated);
    expect(row(container, 4).sentence[1]).toBe(en.activity.actionDesignWaiverRemoved);
    expect(row(container, 4).action.className).toMatch(/^text-\S+ dark:text-\S+$/);
  });

  it("still shows an unknown action as updated, with its title", async () => {
    const { container } = await renderPage("en", en, [activity("unknown", "something_new", { title: "Plan" })]);
    expect(row(container, 0).sentence).toEqual(["Bill W", en.activity.actionUpdated, en.activity.entityProposal]);
    expect(row(container, 0).detail).toBe("Plan");
  });
});

// The approval of a proposal whose design check found a change, or could not check a design, says so.
describe.each(Object.entries({ en, zh, ja, ko }))("%s Activity page: the designs of an approval", (locale, raw) => {
  const messages = raw as typeof en;
  const say = (key: "approvedDesignsChanged" | "approvedDesignsUnchecked", count: number) =>
    createTranslator({ locale, messages })(`activity.${key}`, { count });

  it("names the number of changed designs, of designs that could not be checked, or both", async () => {
    const { container, errors } = await renderPage(locale, messages, [
      activity("changed", "approved", { reviewNote: "ok", designCheck: { changed: 1, added: 1, removed: 1, missing: 1, no_submitted_picture: 1, same: 7 } }),
      activity("one", "approved", { designCheck: { changed: 1 } }),
      activity("unchecked", "approved", { designCheck: { unchecked: 2, same: 1 } }),
      activity("both", "approved", { designCheck: { added: 2, unchecked: 1 } }),
      activity("same", "approved", { designCheck: { same: 4 } }),
      activity("none", "approved", { reviewNote: "ok" }),
      activity("plain", "approved"),
    ]);
    expect(row(container, 0).sentence).toEqual(["Bill W", messages.activity.actionApproved, messages.activity.entityProposal]);
    expect(row(container, 0).detail).toBe(say("approvedDesignsChanged", 5));
    expect(row(container, 1).detail).toBe(say("approvedDesignsChanged", 1));
    expect(row(container, 2).detail).toBe(say("approvedDesignsUnchecked", 2));
    expect(row(container, 3).detail).toBe(`${say("approvedDesignsChanged", 2)} · ${say("approvedDesignsUnchecked", 1)}`);
    // An approval without a change says nothing more, as before.
    for (const index of [4, 5, 6]) expect(row(container, index).detail).toBeNull();
    // Each text carries its number, and the two say different things.
    expect(say("approvedDesignsChanged", 5)).toContain("5");
    expect(say("approvedDesignsUnchecked", 2)).toContain("2");
    expect(say("approvedDesignsChanged", 3)).not.toBe(say("approvedDesignsUnchecked", 3));
    expect(errors).toEqual([]);
  });
});
