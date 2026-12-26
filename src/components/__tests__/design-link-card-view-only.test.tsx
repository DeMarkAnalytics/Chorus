// @vitest-environment jsdom
//
// The view-only design card under the "Design" filter of the Documents page: the stored picture and, for someone who may change
// designs, "Open in editor". The card of the proposal and document pages is covered by designs-panel.test.tsx.

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { StrictMode, act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const { authFetch, toast } = vi.hoisted(() => ({ authFetch: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast }));
import type { DesignLinkDto } from "../design-links/api";
import { DesignLinkCard } from "../design-links/design-link-card";

const snap = (over: Record<string, unknown> = {}) => ({
  uuid: "s1", linkUuid: "l1", trigger: "manual", pinned: false, createdAt: "2026-12-25T10:05:00Z", sourceRevision: "r2", sourceSavedAt: "2026-12-25T10:05:00Z",
  createdByUuid: "u", error: null, imageMime: "image/png", imageUrl: "/api/design/snapshots/s1/image", imageReduced: false, ...over,
});
const pin = (over: Record<string, unknown> = {}) => snap({
  uuid: "s0", pinned: true, trigger: "proposal_approve", createdAt: "2026-12-22T16:40:00Z", sourceSavedAt: "2026-12-22T16:40:00Z", imageUrl: "/api/design/snapshots/s0/image", ...over,
});
const link = (over: Record<string, unknown> = {}) => ({
  uuid: "l1", projectUuid: "proj", proposalUuid: "p-1", documentUuid: null, providerId: "openpencil", externalId: "file-1", kind: "file",
  url: "https://design.example/file/1", title: "Filter bar", createdByUuid: "u", createdAt: "2026-12-21T00:00:00Z",
  latestSnapshot: snap(), pinnedSnapshot: null, ...over,
}) as DesignLinkDto;

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
const fail = (code: string) => new Response(JSON.stringify({ success: false, error: { code, message: "boom" } }), { status: 400 });

function mount(props: { link?: DesignLinkDto; canWrite?: boolean; detail?: React.ReactNode } = {}) {
  const { link: shown = link(), canWrite = true, detail } = props;
  // Strict mode runs every effect twice, as development does: a request on load would show up twice.
  return render(
    <StrictMode>
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <ul><DesignLinkCard viewOnly link={shown} providerName="OpenPencil" canWrite={canWrite} detail={detail} /></ul>
      </NextIntlClientProvider>
    </StrictMode>,
  );
}
const card = () => within(screen.getByTestId("design-link"));
/** The line with the save time of the pinned snapshot. */
const savedTime = (savedAt: string) =>
  `Design saved ${new Date(savedAt).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}`;
const pinnedLine = () => card().getByText(savedTime(pin().sourceSavedAt!)).parentElement!;
/** Long enough for an effect that asks for a preview or a session to have run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  authFetch.mockReset();
  authFetch.mockRejectedValue(new Error("no request is expected"));
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(cleanup);

describe("DesignLinkCard, view only", () => {
  describe("when it appears", () => {
    // A whole file with write permission is the case where the panel's card starts a session at once.
    it.each([
      ["a file, for someone who may change designs", link(), true],
      ["a file, for a reader", link(), false],
      ["a frame", link({ kind: "frame" }), true],
      ["a design without a picture", link({ latestSnapshot: null }), true],
    ])("sends no request and starts no session: %s", async (_name, shown, canWrite) => {
      mount({ link: shown, canWrite });
      await settle();
      expect(authFetch).not.toHaveBeenCalled();
      expect(document.querySelector("iframe")).toBeNull();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("sends none either when the design gets a newer snapshot", async () => {
      const view = mount();
      view.rerender(
        <StrictMode>
          <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
            <ul><DesignLinkCard viewOnly link={link({ latestSnapshot: snap({ uuid: "s2", imageUrl: "/api/design/snapshots/s2/image" }) })} providerName="OpenPencil" canWrite /></ul>
          </NextIntlClientProvider>
        </StrictMode>,
      );
      await settle();
      expect(authFetch).not.toHaveBeenCalled();
      expect(card().getByRole("img")).toHaveAttribute("src", "/api/design/snapshots/s2/image");
    });
  });

  describe("buttons", () => {
    it("has \"Open in editor\" and nothing else for someone who may change designs", () => {
      mount();
      expect(card().getAllByRole("button").map((button) => button.textContent)).toEqual(["Open in editor"]);
      for (const name of ["Refresh", "Unlink", "Add frames", "Link design", en.designLinks.sharePreview]) {
        expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
      }
    });

    it("has no button for a reader", () => {
      mount({ canWrite: false });
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(card().getByText("Filter bar")).toBeInTheDocument();
      expect(card().getByRole("img")).toBeInTheDocument();
    });

    it("opens the editor in a new tab with one session request, made by the press", async () => {
      const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
      const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
      authFetch.mockResolvedValue(ok({ editorUrl: "https://design.example/file/1/edit", embedUrl: "https://design.example/file/1/embed" }));
      const user = userEvent.setup();
      mount();
      await user.click(card().getByRole("button", { name: "Open in editor" }));

      await waitFor(() => expect(tab.location.href).toBe("https://design.example/file/1/edit"));
      // The blank tab is opened first, so the browser does not block it as a popup.
      expect(open).toHaveBeenCalledWith("", "_blank");
      expect(tab.opener).toBeNull();
      expect(authFetch).toHaveBeenCalledTimes(1);
      expect(authFetch.mock.calls[0][0]).toBe("/api/design/links/l1/session");
      expect(authFetch.mock.calls[0][1]).toMatchObject({ method: "POST" });
      // The session's live preview is not drawn: the card stays a picture.
      expect(document.querySelector("iframe")).toBeNull();
      expect(card().getByRole("img")).toBeInTheDocument();
      open.mockRestore();
    });

    it("says why when the editor can't be opened, and closes the blank tab", async () => {
      const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
      const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
      authFetch.mockResolvedValue(fail("DESIGN_AUTH"));
      const user = userEvent.setup();
      mount();
      await user.click(card().getByRole("button", { name: "Open in editor" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.designLinks.errors.auth));
      expect(tab.close).toHaveBeenCalledTimes(1);
      expect(card().getByRole("button", { name: "Open in editor" })).toBeEnabled();
      open.mockRestore();
    });
  });

  describe("what it shows", () => {
    it("loads its picture lazily", () => {
      mount();
      const picture = card().getByRole("img", { name: "Latest snapshot of Filter bar" });
      expect(picture).toHaveAttribute("src", "/api/design/snapshots/s1/image");
      expect(picture).toHaveAttribute("loading", "lazy");
    });

    it("shows the title, the tool and kind, and the save time", () => {
      mount();
      expect(card().getByText("Filter bar")).toBeInTheDocument();
      expect(card().getByText("OpenPencil · file")).toBeInTheDocument();
      expect(card().getByText(savedTime(snap().sourceSavedAt!))).toBeInTheDocument();
      expect(card().queryByTestId("pin-badge")).not.toBeInTheDocument();
    });

    it("leaves out the note that frame links show snapshots only", () => {
      mount({ link: link({ kind: "frame" }) });
      expect(card().getByText("OpenPencil · frame")).toBeInTheDocument();
      expect(screen.queryByText(en.designLinks.embedReasons.frame)).not.toBeInTheDocument();
    });

    it("draws the given line under the tool and kind, above the picture", () => {
      mount({ detail: <p data-testid="detail">Also on document: Checkout visual design</p> });
      const detail = card().getByTestId("detail");
      const kind = card().getByText("OpenPencil · file");
      expect(kind.nextElementSibling).toBe(detail);
      expect(detail.compareDocumentPosition(card().getByRole("img")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("shows \"No preview yet\" and no save time for a design without a stored picture", () => {
      mount({ link: link({ latestSnapshot: null }) });
      expect(card().getByTestId("design-placeholder")).toHaveTextContent("No preview yet");
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
      expect(screen.queryByText(/Design saved/)).not.toBeInTheDocument();
    });

    it("shows the newest picture of a pinned design, the badge and both save times", () => {
      mount({ link: link({ pinnedSnapshot: pin() }) });
      expect(card().getByTestId("pin-badge")).toHaveTextContent("Pinned · on approval");
      expect(card().getByRole("img")).toHaveAttribute("src", "/api/design/snapshots/s1/image");
      expect(card().getByText(savedTime(snap().sourceSavedAt!))).toBeInTheDocument();
      expect(pinnedLine()).toHaveTextContent(`Pinned · ${savedTime(pin().sourceSavedAt!)}`);
    });

    it("shows only the \"Pinned\" line when the pinned snapshot is the newest", () => {
      const pinned = pin();
      mount({ link: link({ latestSnapshot: pinned, pinnedSnapshot: pinned }) });
      expect(card().getByRole("img")).toHaveAttribute("src", "/api/design/snapshots/s0/image");
      expect(card().getAllByText(/Design saved/)).toHaveLength(1);
      expect(pinnedLine()).toHaveTextContent(`Pinned · ${savedTime(pin().sourceSavedAt!)}`);
    });

    it("shows the pinned picture and says why when the last snapshot failed", () => {
      mount({ link: link({ latestSnapshot: snap({ uuid: "s9", error: "timeout: OpenPencil timed out", imageMime: null, imageUrl: null }), pinnedSnapshot: pin({ trigger: "proposal_submit" }) }) });
      expect(card().getByRole("img")).toHaveAttribute("src", "/api/design/snapshots/s0/image");
      expect(card().getByRole("img")).toHaveAttribute("loading", "lazy");
      expect(card().getByRole("alert")).toHaveTextContent("The last snapshot failed: timeout: OpenPencil timed out");
      expect(card().getByTestId("pin-badge")).toHaveTextContent("Pinned · on submit");
    });

    it("shows \"No preview yet\" above the same line when the last snapshot failed and nothing is pinned", () => {
      mount({ link: link({ latestSnapshot: snap({ uuid: "s9", error: "timeout: OpenPencil timed out", imageMime: null, imageUrl: null }) }) });
      const placeholder = card().getByTestId("design-placeholder");
      const alert = card().getByRole("alert");
      expect(placeholder).toHaveTextContent("No preview yet");
      expect(alert).toHaveTextContent("The last snapshot failed: timeout: OpenPencil timed out");
      expect(placeholder.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("says when the picture was reduced to fit the size limit", () => {
      mount({ link: link({ latestSnapshot: snap({ imageReduced: true }) }) });
      expect(card().getByTestId("image-reduced-note")).toHaveTextContent(en.designLinks.imageReduced);
    });
  });

  // A server does not know the reader's time zone, so a card drawn by a server must not write a local time.
  // The dashboard draws its pages in the browser today; this keeps the card safe if that changes.
  it("is taken over from the server by a browser in another time zone without a mismatch, and then shows the reader's time", async () => {
    const tree = (
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <ul>
          <DesignLinkCard viewOnly providerName="OpenPencil" canWrite link={link({ latestSnapshot: snap({ sourceSavedAt: "2026-12-24T23:12:00.000Z" }), pinnedSnapshot: pin() })} />
        </ul>
      </NextIntlClientProvider>
    );
    const zone = process.env.TZ;
    const container = document.createElement("div");
    document.body.append(container);
    try {
      process.env.TZ = "UTC";
      container.innerHTML = renderToString(tree);
      // The server's HTML keeps the line's place with the UTC time, out of sight.
      expect(container.querySelectorAll("time.invisible")).toHaveLength(2);
      expect(container).toHaveTextContent("Design saved 2026-12-24 23:12");
      const picture = container.querySelector("img");

      process.env.TZ = "Asia/Tokyo";
      const mismatch = vi.fn();
      const root = await act(async () => hydrateRoot(container, tree, { onRecoverableError: mismatch }));
      expect(mismatch).not.toHaveBeenCalled();
      // The server's elements were kept, not built again.
      expect(container.querySelector("img")).toBe(picture);
      expect(container).toHaveTextContent("Design saved Dec 25, 2026, 8:12 AM");
      expect(container).toHaveTextContent("Design saved Dec 23, 2026, 1:40 AM");
      expect(container.querySelector("time.invisible")).toBeNull();
      await act(async () => root.unmount());
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
      container.remove();
    }
  });

  it("leaves the card of the proposal and document pages as it was: its picture is not lazy and its buttons are all there", async () => {
    authFetch.mockResolvedValue(ok({ editorUrl: "https://design.example/file/1/edit", embedUrl: null }));
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <ul><DesignLinkCard link={link({ kind: "frame" })} providerName="OpenPencil" canWrite canSnapshot embeddable={false} onChanged={() => {}} onAddFrames={() => {}} /></ul>
      </NextIntlClientProvider>,
    );
    expect(card().getByRole("img")).not.toHaveAttribute("loading");
    expect(card().getAllByRole("button").map((button) => button.textContent)).toEqual(["Open in editor", "Refresh", "Add frames", "Unlink"]);
    expect(card().getByText(en.designLinks.embedReasons.frame)).toBeInTheDocument();
  });
});
