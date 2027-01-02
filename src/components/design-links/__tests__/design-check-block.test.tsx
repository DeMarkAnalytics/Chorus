// @vitest-environment jsdom
//
// What an approve window shows of a design check: every state of the approved design and of the states without a frame.

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";
import type { DesignCheckState } from "@/hooks/use-design-check";
import type { CheckedDesign, DesignCheck, DesignCheckPicture } from "@/services/design-plugins/design-check.service";
import { DesignCheckBlock, DesignCheckConfirm, designCheckIsWide, designCheckParts } from "../design-check-block";

const SUBMITTED_AT = "2026-12-31T10:05:00.000Z";
const SAVED_AT = "2027-01-01T14:32:00.000Z";
// As the window writes a time: the reader's own time zone, 24 hours.
const time = (iso: string) => new Date(iso).toLocaleString("en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const picture = (name: string, savedAt: string | null = SAVED_AT): DesignCheckPicture => ({ snapshotUuid: name, imageUrl: `/api/design/snapshots/${name}/image`, savedAt });
function design(linkUuid: string, result: CheckedDesign["result"], over: Partial<CheckedDesign> = {}): CheckedDesign {
  return {
    linkUuid, title: `Frame ${linkUuid}`, kind: "frame", providerName: "OpenPencil", result, checked: true, failure: null,
    submitted: picture(`${linkUuid}-submitted`, "2026-12-30T09:00:00.000Z"), current: picture(`${linkUuid}-now`), ...over,
  };
}
const unchecked = (linkUuid: string, over: Partial<CheckedDesign> = {}) => {
  const submitted = picture(`${linkUuid}-submitted`, "2026-12-30T09:00:00.000Z");
  return design(linkUuid, "unchecked", { checked: false, failure: "timeout", submitted, current: submitted, ...over });
};
const CONFIRM = new Set(["removed", "missing", "added", "changed", "no_submitted_picture"]);
const check = (designs: CheckedDesign[], submittedAt: string | null = SUBMITTED_AT): DesignCheck => ({
  needsConfirmation: designs.some((one) => CONFIRM.has(one.result)), submittedAt, designs,
});
function state(over: Partial<DesignCheckState> | CheckedDesign[] = {}): DesignCheckState {
  const given = Array.isArray(over) ? { check: check(over) } : over;
  return {
    status: "ready", slow: false, check: null, refused: false, confirmed: false, setConfirmed: vi.fn(), blocksApproval: false,
    checkAgain: vi.fn(), shown: () => undefined, refuse: vi.fn(), ...given,
  };
}
const show = (given: DesignCheckState, busy = false, locale = "en", messages: typeof en = en) => render(
  <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
    <DesignCheckBlock state={given} busy={busy} />
    <DesignCheckConfirm state={given} busy={busy} />
  </NextIntlClientProvider>,
);
const announced = () => screen.getByTestId("design-check-status");
const rows = () => screen.queryAllByTestId("design-check-row");
const marksOf = (row: HTMLElement) => within(row).queryAllByTestId(/^design-mark-/).map((mark) => mark.textContent);

afterEach(cleanup);

describe("DesignCheckBlock", () => {
  it("shows nothing for a proposal without designs or a closed window", () => {
    const { container } = show(state({ status: "off" }));
    expect(container).toBeEmptyDOMElement();
  });

  it("checking: one line, read out to screen readers, and the second line only when the check is slow", () => {
    const first = show(state({ status: "checking", blocksApproval: true }));
    expect(screen.getByTestId("design-check-checking")).toHaveTextContent("Checking the designs…");
    expect(announced()).toHaveAttribute("role", "status");
    expect(announced()).toHaveTextContent("Checking the designs…");
    expect(screen.queryByTestId("design-check-slow")).toBeNull();
    expect(screen.queryByTestId("design-check-confirm")).toBeNull();
    first.unmount();

    show(state({ status: "checking", slow: true, blocksApproval: true }));
    expect(screen.getByTestId("design-check-slow")).toHaveTextContent("Drawing new pictures. This can take up to a minute.");
  });

  it("a failed request: the box without rows, with Check again", async () => {
    const given = state({ status: "failed" });
    show(given);
    const box = screen.getByTestId("design-check-failed");
    expect(box).toHaveTextContent("The designs could not be checked");
    expect(box).toHaveTextContent("Chorus checks them again when you approve, and shows you any change first.");
    expect(announced()).toHaveTextContent("The designs could not be checked");
    expect(rows()).toHaveLength(0);
    expect(screen.queryByTestId("design-check-confirm")).toBeNull();
    await userEvent.click(within(box).getByRole("button", { name: "Check again" }));
    expect(given.checkAgain).toHaveBeenCalledOnce();
  });

  it("Check again can't be used while the approval runs", () => {
    show(state({ status: "failed" }), true);
    expect(screen.getByRole("button", { name: "Check again" })).toBeDisabled();
  });

  it("no picture can be opened large while the approval runs: its answer can replace the list", () => {
    show(state([design("a", "changed"), unchecked("b")]), true);
    const tiles = screen.getAllByTestId("design-check-picture");
    expect(tiles).toHaveLength(3);
    for (const tile of tiles) expect(tile).toBeDisabled();
  });

  it("no change: nothing to see, and the result is read out", () => {
    show(state([design("a", "same"), design("b", "same")]));
    expect(announced()).toHaveTextContent("The designs look the same as at submission.");
    expect(screen.queryByTestId("design-check-changed")).toBeNull();
    expect(screen.queryByTestId("design-check-unchecked")).toBeNull();
    expect(screen.queryByTestId("design-check-confirm")).toBeNull();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  it("changed designs: both pictures with their times, the mark, and the count of the designs that look the same", () => {
    show(state([design("a", "changed"), design("b", "changed"), design("c", "same"), design("d", "same"), design("e", "same")]));
    const box = screen.getByTestId("design-check-changed");
    expect(box).toHaveTextContent("2 designs changed after submission");
    expect(box).toHaveTextContent("If you approve, the pictures under Now become the approved ones.");
    expect(announced()).toHaveTextContent("2 designs changed after submission");
    expect(rows().map((row) => row.dataset.result)).toEqual(["changed", "changed"]);

    const first = rows()[0];
    expect(first).toHaveTextContent("Frame a");
    expect(first).toHaveTextContent("OpenPencil · frame");
    expect(marksOf(first)).toEqual(["Changed"]);
    // The submitted picture carries the time of the submission, the new one the time its design was saved.
    expect(first).toHaveTextContent(`Submitted${time(SUBMITTED_AT)}`);
    expect(first).toHaveTextContent(`Nowsaved ${time(SAVED_AT)}`);
    const tiles = within(first).getAllByTestId("design-check-picture");
    expect(tiles.map((tile) => tile.getAttribute("aria-label"))).toEqual(["Submitted, Frame a: open large", "Now, Frame a: open large"]);
    expect(tiles.map((tile) => tile.querySelector("img")!.getAttribute("src"))).toEqual(["/api/design/snapshots/a-submitted/image", "/api/design/snapshots/a-now/image"]);
    // A long list loads only the pictures that come into view.
    expect(tiles.map((tile) => tile.querySelector("img")!.getAttribute("loading"))).toEqual(["lazy", "lazy"]);
    expect(tiles.every((tile) => !(tile as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByTestId("design-check-same")).toHaveTextContent("3 other designs look the same as at submission.");
    expect(within(screen.getByTestId("design-check-same")).queryByTestId("design-mark-fresh")).toBeNull();
    expect(screen.queryByTestId("design-check-unchecked")).toBeNull();
    expect(screen.queryByTestId("design-check-refused")).toBeNull();
  });

  it("one changed design, one that looks the same, and times that are not known", () => {
    show(state({ check: check([design("a", "changed", { title: null, providerName: null, current: picture("a-now", null) }), design("b", "same")], null) }));
    const box = screen.getByTestId("design-check-changed");
    expect(box).toHaveTextContent("1 design changed after submission");
    expect(box).toHaveTextContent("If you approve, the picture under Now becomes the approved one.");
    expect(rows()[0]).toHaveTextContent("Untitled design");
    expect(rows()[0]).toHaveTextContent("NowSave time unknown");
    expect(within(rows()[0]).getAllByTestId("design-check-picture")[0]).toHaveAccessibleName("Submitted, Untitled design: open large");
    expect(screen.getByTestId("design-check-same")).toHaveTextContent("1 other design looks the same as at submission.");
  });

  it("no line about the other designs when none looks the same", () => {
    show(state([design("a", "changed")]));
    expect(screen.queryByTestId("design-check-same")).toBeNull();
  });

  it("added: the new picture, and the place of the submitted one says why it is empty", () => {
    show(state([design("a", "added", { submitted: null })]));
    const [row] = rows();
    expect(marksOf(row)).toEqual(["Added"]);
    // Once as the empty place beside the picture, once as the line under it on a phone.
    expect(within(row).getAllByText("Not linked when submitted")).toHaveLength(2);
    expect(within(row).getAllByTestId("design-check-picture")).toHaveLength(1);
    expect(within(row).getByTestId("design-check-picture")).toHaveAccessibleName("Now, Frame a: open large");
  });

  it("added without any picture: the card's empty preview in the place of Now", () => {
    show(state([design("a", "added", { submitted: null, current: null, checked: false, failure: "unsupported" })]));
    const [row] = rows();
    expect(marksOf(row)).toEqual(["Not checked", "Added"]);
    expect(within(row).getByTestId("design-check-no-preview")).toHaveTextContent("No preview yet");
    expect(within(row).queryByTestId("design-check-picture")).toBeNull();
    // Its tool gave no answer, so the second box is there for Check again, without a row of its own.
    const second = screen.getByTestId("design-check-unchecked");
    expect(second).toHaveTextContent('The design marked "Not checked" may have changed again.');
    expect(second).not.toHaveTextContent("You can still approve");
    expect(within(second).queryAllByTestId("design-check-row")).toHaveLength(0);
  });

  it("removed: the name and one line, no pictures", () => {
    show(state([design("a", "removed", { submitted: null, current: null })]));
    const [row] = rows();
    expect(marksOf(row)).toEqual(["Removed"]);
    expect(row).toHaveTextContent("Unlinked after submission. Chorus no longer has its picture.");
    expect(within(row).queryByTestId("design-check-picture")).toBeNull();
    expect(within(row).queryByTestId("design-check-no-preview")).toBeNull();
  });

  it("missing: the last picture on the left with its date, and the right side says that it was not found", () => {
    show(state([design("a", "missing", { submitted: null, current: picture("a-last") }), design("b", "missing", { submitted: null, current: picture("b-last", null) })]));
    const [row, undated] = rows();
    expect(marksOf(row)).toEqual(["Not found"]);
    expect(row).toHaveTextContent(`Last picture${time(SAVED_AT)}`);
    expect(row).not.toHaveTextContent("saved");
    expect(row).not.toHaveTextContent("Submitted");
    expect(within(row).getAllByText("Not found in the design file")).toHaveLength(2);
    expect(within(row).getByTestId("design-check-picture")).toHaveAccessibleName("Last picture, Frame a: open large");
    expect(undated).toHaveTextContent("Last picture");
    expect(screen.getByTestId("design-check-confirm")).toHaveTextContent("I have looked at the 2 changed designs");
  });

  it("no picture from the submission: its own title, text and confirmation", () => {
    show(state([design("a", "no_submitted_picture", { submitted: null }), design("b", "same")]));
    const box = screen.getByTestId("design-check-changed");
    expect(box).toHaveTextContent("1 design may have changed after submission");
    expect(box).toHaveTextContent("Chorus has no picture from the submission to compare it with. If you approve, the picture under Now becomes the approved one.");
    expect(marksOf(rows()[0])).toEqual(["Can't compare"]);
    expect(within(rows()[0]).getAllByText("No picture from the submission")).toHaveLength(2);
    expect(screen.getByTestId("design-check-confirm")).toHaveTextContent("I have looked at this design");
    expect(announced()).toHaveTextContent("1 design may have changed after submission");
  });

  it("several designs without a submission picture, and a mix with a changed one", () => {
    const first = show(state([design("a", "no_submitted_picture", { submitted: null }), design("b", "no_submitted_picture", { submitted: null })]));
    expect(screen.getByTestId("design-check-changed")).toHaveTextContent("2 designs may have changed after submission");
    expect(screen.getByTestId("design-check-changed")).toHaveTextContent("Chorus has no pictures from the submission to compare them with.");
    expect(screen.getByTestId("design-check-confirm")).toHaveTextContent("I have looked at these 2 designs");
    first.unmount();

    show(state([design("a", "no_submitted_picture", { submitted: null }), design("b", "changed")]));
    expect(screen.getByTestId("design-check-changed")).toHaveTextContent("2 designs changed after submission");
    expect(screen.getByTestId("design-check-confirm")).toHaveTextContent("I have looked at the 2 changed designs");
  });

  describe("designs that were not checked", () => {
    it("the tool didn't answer: the box with the picture that an approval approves, and no confirmation", async () => {
      const given = state([unchecked("a"), unchecked("b", { failure: "upstream" }), design("c", "same")]);
      show(given);
      const box = screen.getByTestId("design-check-unchecked");
      expect(box).toHaveTextContent("The design tool didn't answer");
      expect(box).toHaveTextContent("Chorus couldn't check whether these 2 designs changed. You can still approve: the pictures shown here become the approved ones.");
      expect(announced()).toHaveTextContent("The design tool didn't answer");
      const [row] = rows();
      expect(marksOf(row)).toEqual(["Not checked"]);
      expect(row).toHaveTextContent(`Picture from the submission, ${time(SUBMITTED_AT)}`);
      expect(within(row).getByTestId("design-check-picture")).toHaveAccessibleName("Submitted, Frame a: open large");
      expect(screen.queryByTestId("design-check-changed")).toBeNull();
      expect(screen.queryByTestId("design-check-confirm")).toBeNull();
      await userEvent.click(within(box).getByRole("button", { name: "Check again" }));
      expect(given.checkAgain).toHaveBeenCalledOnce();
    });

    it("without a list to confirm, the designs that look the same are counted at the bottom of this box", () => {
      const first = show(state([unchecked("a"), design("b", "same"), design("c", "same")]));
      const box = screen.getByTestId("design-check-unchecked");
      const line = within(box).getByTestId("design-check-same");
      expect(line).toHaveTextContent("2 other designs look the same as at submission.");
      // Under the rows, as the last part of the box.
      expect(box.lastElementChild).toBe(line);
      expect(within(line).queryByTestId("design-mark-fresh")).toBeNull();
      first.unmount();

      // No line when no design looks the same.
      const none = show(state([unchecked("a")]));
      expect(screen.queryByTestId("design-check-same")).toBeNull();
      none.unmount();

      // Beside a list to confirm the line stays in the first box, once.
      show(state([design("a", "changed"), unchecked("b"), design("c", "same")]));
      expect(screen.getAllByTestId("design-check-same")).toHaveLength(1);
      expect(screen.getByTestId("design-check-changed")).toContainElement(screen.getByTestId("design-check-same"));
      expect(within(screen.getByTestId("design-check-unchecked")).queryByTestId("design-check-same")).toBeNull();
    });

    it.each(["auth", "unsupported", "editor_not_open"] as const)("not checked for %s is no outage: the title says that the designs could not be checked", (failure) => {
      show(state([unchecked("a", { failure }), unchecked("b")]));
      expect(screen.getByTestId("design-check-unchecked")).toHaveTextContent("The designs could not be checked");
    });

    it("the line under the name says which picture is shown", () => {
      const loose = picture("loose", "2026-12-29T08:00:00.000Z");
      show(state({ check: check([
        unchecked("from-submission"),
        unchecked("newest", { submitted: null, current: loose }),
        unchecked("newest-undated", { submitted: null, current: picture("undated", null) }),
        unchecked("none", { submitted: null, current: null }),
      ]) }));
      const [fromSubmission, newest, undated, none] = rows();
      expect(fromSubmission).toHaveTextContent(`Picture from the submission, ${time(SUBMITTED_AT)}`);
      expect(newest).toHaveTextContent(`Newest picture, saved ${time("2026-12-29T08:00:00.000Z")}`);
      expect(within(newest).getByTestId("design-check-picture")).toHaveAccessibleName("Now, Frame newest: open large");
      expect(undated).toHaveTextContent("Newest picture");
      expect(undated).not.toHaveTextContent("saved");
      expect(within(none).getByTestId("design-check-no-preview")).toHaveTextContent("No preview yet");
      expect(none).not.toHaveTextContent("picture");
    });

    it("a submission picture without a known submission time", () => {
      show(state({ check: check([unchecked("a")], null) }));
      expect(rows()[0]).toHaveTextContent("Picture from the submission");
      expect(rows()[0]).not.toHaveTextContent("Picture from the submission,");
    });

    it("a changed and an unchecked design: two boxes, and the confirmation counts only the first", () => {
      show(state([design("a", "changed"), unchecked("b"), design("c", "same")]));
      expect(within(screen.getByTestId("design-check-changed")).getAllByTestId("design-check-row")).toHaveLength(1);
      expect(within(screen.getByTestId("design-check-unchecked")).getAllByTestId("design-check-row")).toHaveLength(1);
      // Beside a list to confirm the box doesn't say "You can still approve": the confirmation comes first.
      expect(screen.getByTestId("design-check-unchecked")).toHaveTextContent("Chorus couldn't check whether this design changed. The picture shown here becomes the approved one.");
      expect(screen.getByTestId("design-check-unchecked")).not.toHaveTextContent("You can still approve");
      expect(screen.getByTestId("design-check-confirm")).toHaveTextContent("I have looked at this design");
      expect(announced()).toHaveTextContent("1 design changed after submission");
    });

    it("a known change of a design without an answer stays in the first box with both marks, and the second box offers Check again", () => {
      show(state([design("a", "changed", { checked: false, failure: "timeout" }), design("b", "same")]));
      const first = within(screen.getByTestId("design-check-changed")).getAllByTestId("design-check-row");
      expect(marksOf(first[0])).toEqual(["Not checked", "Changed"]);
      const second = screen.getByTestId("design-check-unchecked");
      expect(within(second).queryAllByTestId("design-check-row")).toHaveLength(0);
      expect(within(second).getByRole("button", { name: "Check again" })).toBeEnabled();
      expect(second).toHaveTextContent('The design marked "Not checked" may have changed again.');
      expect(second).not.toHaveTextContent("You can still approve");
    });

    it("the text of the second box counts its own rows, not the designs without an answer that stand in the first box", () => {
      const known = (linkUuid: string) => design(linkUuid, "changed", { checked: false, failure: "timeout" });
      const first = show(state([known("a"), unchecked("b"), unchecked("c")]));
      const box = screen.getByTestId("design-check-unchecked");
      expect(within(box).getAllByTestId("design-check-row")).toHaveLength(2);
      expect(box).toHaveTextContent("Chorus couldn't check whether these 2 designs changed. The pictures shown here become the approved ones.");
      first.unmount();

      // Without a row of its own, the box points to the marks in the first box.
      show(state([known("a"), known("b")]));
      const empty = screen.getByTestId("design-check-unchecked");
      expect(within(empty).queryAllByTestId("design-check-row")).toHaveLength(0);
      expect(empty).toHaveTextContent('The designs marked "Not checked" may have changed again.');
      expect(empty).not.toHaveTextContent("Chorus couldn't check");
    });

    it.each([["zh", zh], ["ja", ja], ["ko", ko]] as const)("the three texts of the second box in %s", (locale, messages) => {
      const known = (linkUuid: string) => design(linkUuid, "changed", { checked: false, failure: "timeout" });
      const text = (designs: CheckedDesign[]) => {
        const shown = show(state(designs), false, locale, messages);
        const found = screen.getByTestId("design-check-unchecked").querySelector("p")!.textContent!;
        shown.unmount();
        return found;
      };
      const alone = text([unchecked("a"), unchecked("b")]);
      const beside = text([known("a"), unchecked("b"), unchecked("c")]);
      const inList = text([known("a"), known("b")]);
      // Alone and beside a list both count the two rows. Only the text of the box alone says more: that Approve works.
      expect(alone).toContain("2");
      expect(beside).toContain("2");
      expect(beside).not.toContain("3");
      expect(alone.length).toBeGreaterThan(beside.length);
      // Without rows the text names the mark that the designs carry in the first box.
      expect(inList).toContain(messages.designCheck.marks.unchecked);
      expect(new Set([alone, beside, inList]).size).toBe(3);
      for (const each of [alone, beside, inList]) expect(each).not.toMatch(/[{}#]|plural/);
    });
  });

  describe("after a refused approval", () => {
    it("says at the top of the list why nothing was approved, and marks what is new since the approver looked", () => {
      show(state({ refused: true, check: check([
        design("a", "changed", { changedSinceShown: true }), design("b", "changed", { changedSinceShown: false }), unchecked("c", { changedSinceShown: true }),
      ]) }));
      const banner = screen.getByTestId("design-check-refused");
      expect(banner).toHaveAttribute("role", "alert");
      expect(banner).toHaveTextContent("Not approved: the designs changed while this window was open");
      expect(banner).toHaveTextContent("Look at the list again, then set the checkbox.");
      expect(screen.getByTestId("design-check-changed")).toContainElement(banner);
      expect(rows().map(marksOf)).toEqual([["New since you looked", "Changed"], ["Changed"], ["New since you looked", "Not checked"]]);
    });

    it("a design of the earlier list that looks the same again is not a row: the line that counts it carries the mark", () => {
      const again = check([design("a", "changed", { changedSinceShown: false }), design("b", "same", { changedSinceShown: true }), design("c", "same")]);
      const first = show(state({ refused: true, check: again }));
      expect(rows().map(marksOf)).toEqual([["Changed"]]);
      const line = screen.getByTestId("design-check-same");
      expect(line).toHaveTextContent("2 other designs look the same as at submission.");
      expect(within(line).getByTestId("design-mark-fresh")).toHaveTextContent("New since you looked");
      first.unmount();

      // Not when the designs that look the same did so before.
      show(state({ refused: true, check: check([design("a", "changed", { changedSinceShown: true }), design("b", "same", { changedSinceShown: false })]) }));
      expect(within(screen.getByTestId("design-check-same")).queryByTestId("design-mark-fresh")).toBeNull();
    });

    it("with nothing left to confirm: the message alone, no list and no checkbox", () => {
      show(state({ refused: true, check: check([design("a", "same", { changedSinceShown: true })]) }));
      const banner = screen.getByTestId("design-check-refused");
      expect(banner).toHaveTextContent("The designs now look the same as at submission. You can approve.");
      expect(screen.queryByTestId("design-check-changed")).toBeNull();
      expect(rows()).toHaveLength(0);
      expect(screen.queryByTestId("design-check-confirm")).toBeNull();
      // The alert is read out itself, so the status line stays empty.
      expect(announced()).toBeEmptyDOMElement();
    });

    it("nothing left to confirm, but designs that could not be checked: the message says so and stands above their box", () => {
      const first = show(state({ refused: true, check: check([design("a", "same", { changedSinceShown: true }), unchecked("b", { changedSinceShown: true }), unchecked("c")]) }));
      const banner = screen.getByTestId("design-check-refused");
      expect(banner).toHaveTextContent("Not approved: the designs changed while this window was open");
      expect(banner).toHaveTextContent("No change is left to confirm. The designs below could not be checked.");
      expect(banner).not.toHaveTextContent("You can approve");
      const box = screen.getByTestId("design-check-unchecked");
      expect(banner.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(box).not.toContainElement(banner);
      expect(screen.queryByTestId("design-check-changed")).toBeNull();
      expect(screen.queryByTestId("design-check-confirm")).toBeNull();
      expect(rows().map(marksOf)).toEqual([["New since you looked", "Not checked"], ["Not checked"]]);
      // The design of the earlier list that looks the same again: the count line of this box carries the mark.
      const line = within(box).getByTestId("design-check-same");
      expect(line).toHaveTextContent("1 other design looks the same as at submission.");
      expect(within(line).getByTestId("design-mark-fresh")).toHaveTextContent("New since you looked");
      first.unmount();

      // One design, and the design that looks the same did so before: the singular, and no mark on the line.
      show(state({ refused: true, check: check([design("a", "same", { changedSinceShown: false }), unchecked("b", { changedSinceShown: true })]) }));
      expect(screen.getByTestId("design-check-refused")).toHaveTextContent("No change is left to confirm. The design below could not be checked.");
      expect(within(screen.getByTestId("design-check-same")).queryByTestId("design-mark-fresh")).toBeNull();
    });

    it.each([["zh", zh], ["ja", ja], ["ko", ko]] as const)("the message for designs that could not be checked in %s", (locale, messages) => {
      const text = (designs: CheckedDesign[]) => {
        const shown = show(state({ refused: true, check: check(designs) }), false, locale, messages);
        const found = screen.getByTestId("design-check-refused").querySelectorAll("p")[1].textContent!;
        const line = screen.queryByTestId("design-check-same")?.textContent;
        shown.unmount();
        return { found, line };
      };
      const same = text([design("a", "same", { changedSinceShown: true })]);
      const notChecked = text([design("a", "same", { changedSinceShown: true }), unchecked("b")]);
      expect(notChecked.found).not.toBe(same.found);
      expect(notChecked.found).not.toMatch(/[{}#]|plural|[A-Za-z]{4}/);
      // The count line of the second box, with the mark, is drawn in this language too.
      expect(same.line).toBeUndefined();
      expect(notChecked.line).toContain("1");
      expect(notChecked.line).toContain(messages.designCheck.marks.fresh);
    });

    it("a list that came without a list before has no message", () => {
      show(state({ refused: false, check: check([design("a", "changed")]) }));
      expect(screen.queryByTestId("design-check-refused")).toBeNull();
    });
  });

  describe("a picture opened large", () => {
    it("opens above the window on the side of the picture, and the switch and the arrow keys change the side", async () => {
      const user = userEvent.setup();
      show(state([design("a", "changed")]));
      const [submittedTile, nowTile] = screen.getAllByTestId("design-check-picture");
      await user.click(nowTile);

      const view = within(screen.getByTestId("design-check-large"));
      expect(screen.getByTestId("design-check-large")).toHaveAccessibleName("Frame a");
      expect(screen.getByTestId("design-check-large")).toHaveAccessibleDescription("OpenPencil · frame");
      const [submitted, now] = [view.getByTestId("design-check-large-submitted"), view.getByTestId("design-check-large-now")];
      expect(submitted).toHaveTextContent(`Submitted${time(SUBMITTED_AT)}`);
      expect(now).toHaveTextContent(`Nowsaved ${time(SAVED_AT)}`);
      expect(now).toHaveAttribute("aria-selected", "true");
      expect(view.getByRole("img")).toHaveAttribute("src", "/api/design/snapshots/a-now/image");
      expect(view.getByRole("img")).toHaveAccessibleName("Now: Frame a");
      expect(view.getAllByRole("link", { name: "Open full size" })[0]).toHaveAttribute("href", "/api/design/snapshots/a-now/image");
      expect(view.getAllByRole("link", { name: "Open full size" })[0]).toHaveAttribute("target", "_blank");
      expect(view.getByText("The left and right arrow keys switch between Submitted and Now")).toBeInTheDocument();
      // The line a phone shows in place of the times in the switch.
      expect(view.getByText(`Saved ${time(SAVED_AT)}`)).toBeInTheDocument();

      // On the switch the keys move as in any tab list, without going round.
      now.focus();
      await user.keyboard("{ArrowLeft}");
      await waitFor(() => expect(submitted).toHaveAttribute("aria-selected", "true"));
      expect(view.getByRole("img")).toHaveAttribute("src", "/api/design/snapshots/a-submitted/image");
      expect(view.getByText(`Submitted ${time(SUBMITTED_AT)}`)).toBeInTheDocument();
      await user.keyboard("{ArrowLeft}");
      expect(submitted).toHaveAttribute("aria-selected", "true");

      // And from anywhere else in the view.
      view.getByRole("button", { name: "Close" }).focus();
      await user.keyboard("{ArrowRight}");
      expect(now).toHaveAttribute("aria-selected", "true");
      await user.keyboard("{ArrowRight}");
      expect(now).toHaveAttribute("aria-selected", "true");
      await user.keyboard("{ArrowLeft}");
      expect(submitted).toHaveAttribute("aria-selected", "true");
      // Not with a modifier key, which belongs to the browser, and not with another key.
      await user.keyboard("{Alt>}{ArrowRight}{/Alt}{Control>}{ArrowRight}{/Control}{Shift>}{ArrowRight}{/Shift}{Meta>}{ArrowRight}{/Meta}{ArrowDown}");
      expect(submitted).toHaveAttribute("aria-selected", "true");
      await user.click(now);
      expect(now).toHaveAttribute("aria-selected", "true");

      // Esc closes only this view, and the focus is back on the picture it was opened from.
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("design-check-large")).toBeNull());
      expect(screen.getByTestId("design-check-changed")).toBeInTheDocument();
      await waitFor(() => expect(document.activeElement).toBe(nowTile));

      await user.click(submittedTile);
      expect(screen.getByTestId("design-check-large-submitted")).toHaveAttribute("aria-selected", "true");
      await user.click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(document.activeElement).toBe(submittedTile));
    });

    it("a design with one picture: the other side is off, and the arrow keys do nothing", async () => {
      const user = userEvent.setup();
      show(state([design("a", "added", { submitted: null, current: picture("a-now", null) })]));
      await user.click(screen.getByTestId("design-check-picture"));
      const view = within(screen.getByTestId("design-check-large"));
      expect(view.getByTestId("design-check-large-submitted")).toBeDisabled();
      expect(view.getByTestId("design-check-large-submitted")).toHaveTextContent("Submitted");
      expect(view.getByTestId("design-check-large-now")).toHaveAttribute("aria-selected", "true");
      // In the switch, and in the line a phone shows.
      expect(view.getAllByText("Save time unknown")).toHaveLength(2);
      expect(view.queryByText("The left and right arrow keys switch between Submitted and Now")).toBeNull();
      view.getByRole("button", { name: "Close" }).focus();
      await user.keyboard("{ArrowLeft}");
      expect(view.getByTestId("design-check-large-now")).toHaveAttribute("aria-selected", "true");
      expect(view.getByRole("img")).toHaveAttribute("src", "/api/design/snapshots/a-now/image");
    });

    it("the last picture of a design that is gone, with and without its date", async () => {
      const user = userEvent.setup();
      show(state([design("a", "missing", { submitted: null, current: picture("a-last") }), design("b", "missing", { submitted: null, current: picture("b-last", null) })]));
      const [dated, undated] = screen.getAllByTestId("design-check-picture");
      await user.click(dated);
      let view = within(screen.getByTestId("design-check-large"));
      expect(view.getByTestId("design-check-large-now")).toHaveTextContent(`Last picture${time(SAVED_AT)}`);
      expect(view.getByTestId("design-check-large-submitted")).toBeDisabled();
      expect(view.getByText(`Last picture ${time(SAVED_AT)}`)).toBeInTheDocument();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("design-check-large")).toBeNull());
      await user.click(undated);
      view = within(screen.getByTestId("design-check-large"));
      expect(view.getByTestId("design-check-large-now")).toHaveTextContent(/^Last picture$/);
    });

    it("the picture of a design that was not checked opens on the side it belongs to", async () => {
      const user = userEvent.setup();
      show(state({ check: check([
        unchecked("a"), unchecked("b", { submitted: null, current: picture("b-loose", "2026-12-29T08:00:00.000Z") }),
        unchecked("c", { submitted: null, current: picture("c-loose", null) }),
      ], null) }));
      const [fromSubmission, newest, undated] = screen.getAllByTestId("design-check-picture");
      await user.click(fromSubmission);
      let view = within(screen.getByTestId("design-check-large"));
      expect(view.getByTestId("design-check-large-submitted")).toHaveAttribute("aria-selected", "true");
      expect(view.getByTestId("design-check-large-submitted")).toHaveTextContent(/^Submitted$/);
      expect(view.getByTestId("design-check-large-now")).toBeDisabled();
      expect(view.getAllByText("Picture from the submission").length).toBeGreaterThan(0);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("design-check-large")).toBeNull());

      await user.click(newest);
      view = within(screen.getByTestId("design-check-large"));
      expect(view.getByTestId("design-check-large-now")).toHaveAttribute("aria-selected", "true");
      expect(view.getByTestId("design-check-large-now")).toHaveTextContent(`Nowsaved ${time("2026-12-29T08:00:00.000Z")}`);
      expect(view.getByTestId("design-check-large-submitted")).toBeDisabled();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("design-check-large")).toBeNull());

      await user.click(undated);
      expect(screen.getByTestId("design-check-large-now")).toHaveTextContent(/^Now$/);
    });

    it("the submission picture of an unchecked design shows the time of the submission", async () => {
      show(state([unchecked("a")]));
      await userEvent.click(screen.getByTestId("design-check-picture"));
      expect(screen.getByTestId("design-check-large-submitted")).toHaveTextContent(`Submitted${time(SUBMITTED_AT)}`);
    });
  });
});

describe("DesignCheckConfirm", () => {
  it("is there only while a design needs the confirmation", () => {
    for (const given of [state({ status: "checking" }), state({ status: "failed" }), state([design("a", "same"), unchecked("b")])]) {
      const shown = show(given);
      expect(screen.queryByTestId("design-check-confirm")).toBeNull();
      shown.unmount();
    }
    // The server says that a confirmation is needed, and the list has nothing to confirm: no checkbox without a count.
    show(state({ check: { needsConfirmation: true, submittedAt: null, designs: [design("a", "same")] } }));
    expect(screen.queryByTestId("design-check-confirm")).toBeNull();
  });

  it("sets and clears the confirmation, by its box and by its text", async () => {
    const user = userEvent.setup();
    const given = state([design("a", "changed"), design("b", "added", { submitted: null })]);
    const shown = show(given);
    const box = screen.getByRole("checkbox", { name: "I have looked at the 2 changed designs" });
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(given.setConfirmed).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByText("I have looked at the 2 changed designs"));
    expect(given.setConfirmed).toHaveBeenCalledTimes(2);
    shown.unmount();

    const confirmed = state({ check: given.check, confirmed: true });
    show(confirmed);
    expect(screen.getByRole("checkbox")).toBeChecked();
    await user.click(screen.getByRole("checkbox"));
    expect(confirmed.setConfirmed).toHaveBeenLastCalledWith(false);
  });

  it("can't be changed while the approval runs", () => {
    show(state([design("a", "changed")]), true);
    expect(screen.getByRole("checkbox")).toBeDisabled();
  });
});

describe("what the window takes from a check", () => {
  it("the parts of the list", () => {
    const parts = designCheckParts(check([
      design("a", "changed"), design("b", "changed", { checked: false, failure: "timeout" }), unchecked("c"), design("d", "same"), design("e", "same"),
      design("f", "removed"), design("g", "added"), design("h", "missing"), design("i", "no_submitted_picture"),
    ]));
    expect(parts.toConfirm.map((one) => one.linkUuid)).toEqual(["a", "b", "f", "g", "h", "i"]);
    expect(parts.notChecked.map((one) => one.linkUuid)).toEqual(["b", "c"]);
    expect(parts.uncheckedRows.map((one) => one.linkUuid)).toEqual(["c"]);
    expect(parts.same).toBe(2);
    expect(parts.sameIsNew).toBe(false);
    expect(designCheckParts(check([design("a", "changed"), design("b", "same", { changedSinceShown: true })])).sameIsNew).toBe(true);
    // Only a design that looks the same now counts for it.
    expect(designCheckParts(check([design("a", "changed", { changedSinceShown: true }), design("b", "same")])).sameIsNew).toBe(false);
  });

  it("is wide while it lists designs, which show pictures", () => {
    expect(designCheckIsWide(state({ status: "checking" }))).toBe(false);
    expect(designCheckIsWide(state({ status: "failed" }))).toBe(false);
    expect(designCheckIsWide(state([design("a", "same")]))).toBe(false);
    expect(designCheckIsWide(state([design("a", "changed")]))).toBe(true);
    expect(designCheckIsWide(state([unchecked("a")]))).toBe(true);
    expect(designCheckIsWide(state([design("a", "removed", { submitted: null, current: null })]))).toBe(true);
  });
});
