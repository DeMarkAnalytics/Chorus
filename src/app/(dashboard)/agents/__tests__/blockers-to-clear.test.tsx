// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it } from "vitest";
import enFile from "../../../../../messages/en.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import zh from "../../../../../messages/zh.json";
import type { BlockerGroup, BlockerToClear } from "@/services/blockers-to-clear.service";
import { BlockersToClear } from "../blockers-to-clear";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

const en = withProductName(enFile);

const since = "2026-12-27T12:00:00Z";
const asOf = "2026-12-29T12:00:00Z";

function blocker(key: string, extra: Partial<BlockerToClear> = {}): BlockerToClear {
  return { key, kind: "task", item: { type: "task", uuid: key, projectUuid: "project", title: key }, taskState: "ready",
    actors: [], unassigned: false, reason: null, until: null, pullRequest: null, setBy: null, questionCount: null, since, holdsUp: [], highestPriority: null,
    ...extra };
}

function show(groups: BlockerGroup[] | null) {
  return render(<NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
    <BlockersToClear groups={groups} agentName="Atlas" asOf={asOf} viewerUuid="you" />
  </NextIntlClientProvider>);
}

afterEach(cleanup);

describe("BlockersToClear", () => {
  it("hides an empty list and displays a failed read", () => {
    const empty = show([]);
    expect(empty.container).toBeEmptyDOMElement();
    empty.unmount();
    show(null);
    expect(screen.getByRole("status")).toHaveTextContent("Couldn’t read blockers to clear.");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("shows exactly five rows without a disclosure when there are only five", () => {
    show([{ who: "you", actors: [], blockers: Array.from({ length: 5 }, (_, i) => blocker(`Task ${i}`)) }]);
    expect(screen.getByRole("heading", { name: "Blockers to clear 5" })).toBeVisible();
    expect(screen.getAllByRole("link")).toHaveLength(5);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("uses one limit across groups, opens via keyboard, and focuses the first new row", async () => {
    const user = userEvent.setup();
    show([
      { who: "you", actors: [], blockers: Array.from({ length: 5 }, (_, i) => blocker(`Task ${i}`)) },
      { who: "outside", actors: [], blockers: [blocker("Last")] },
    ]);
    expect(screen.getByRole("heading", { name: "Blockers to clear 6" })).toBeVisible();
    expect(screen.queryByText(`Outside ${PRODUCT_NAME}`)).not.toBeInTheDocument();
    const more = screen.getByRole("button", { name: "+1 more" });
    more.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Last").closest('[role="row"]')).toHaveFocus();
    expect(screen.getByRole("link", { name: "Open task: Last" })).toHaveAttribute("href", "/projects/project/tasks/Last");
    expect(screen.getByText(`Outside ${PRODUCT_NAME}`)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(more).toHaveFocus();
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Last")).not.toBeInTheDocument();
  });

  it("renders every note, a held task, an unknown kind, and related links", () => {
    show([{ who: "agent", actors: [], blockers: [
      blocker("Offline item", { actors: [{ type: "agent", uuid: "a", name: "Vega", note: { kind: "offline", since } }] }),
      blocker("Limited item", { actors: [{ type: "agent", uuid: "a", name: "Vega", note: { kind: "limit", until: since } }] }),
      blocker("Stopped item", { actors: [{ type: "agent", uuid: "a", name: "Vega", note: { kind: "stopped", at: since } }] }),
      blocker("Mystery item", { kind: "future_gate" as BlockerToClear["kind"] }),
      blocker("Flagged task", { kind: "manual_block", reason: "Vendor reply", highestPriority: "high",
        holdsUp: [{ uuid: "held", title: "Held task", projectUuid: "other", priority: "high" }] }),
    ] }]);
    for (const label of [/Offline since Dec 27/, /At its plan limit until Dec 27/, /Last run stopped Dec 27/]) {
      expect(screen.getByText(label)).toBeVisible();
    }
    expect(screen.getByRole("link", { name: "Open task: Mystery item" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Held task" })).toHaveAttribute("href", "/projects/other/tasks/held");
    expect(screen.getByRole("link", { name: "Flagged task" })).toBeVisible();
    expect(screen.getByText("High")).toBeVisible();
    expect(screen.getAllByText("Holds up no task in the queue")).toHaveLength(4);
  });

  it("includes every new message in all four locales", () => {
    for (const messages of [ja, ko, zh]) {
      expect(Object.keys(messages.blockersToClear)).toEqual(Object.keys(en.blockersToClear));
      expect(Object.keys(messages.blockersToClear.open)).toEqual(Object.keys(en.blockersToClear.open));
    }
  });
});

it("names the pull request that a flagged task waits for", () => {
  const pullRequest = { url: "https://github.com/acme/mail-kit/pull/32", name: "acme/mail-kit#32", host: "GitHub", status: "approved" as const, problem: null };
  show([{ who: "outside", actors: [], blockers: [
    blocker("Waits", { kind: "manual_block", reason: "Needs the new API", pullRequest }), blocker("Other", { kind: "manual_block", reason: "Vendor reply" }),
  ] }]);
  expect(screen.getByRole("link", { name: "acme/mail-kit #32" })).toHaveAttribute("href", pullRequest.url);
  expect(screen.getAllByText("Approved")).toHaveLength(1);
});
