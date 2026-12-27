// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";

const { authFetch, toast } = vi.hoisted(() => ({ authFetch: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast }));
import { PROPOSAL_DESIGN_CHANGED } from "../design-links/api";
import { DesignsPanel } from "../design-links/designs-panel";

const PROPOSAL = "p-1";
const linked = { linked: true, scope: "write", expiresAt: null, updatedAt: "2026-12-21T00:00:00Z" };
const unlinked = { linked: false, scope: null, expiresAt: null, updatedAt: null };

const snap = (over: Record<string, unknown> = {}) => ({
  uuid: "s1", linkUuid: "l1", trigger: "manual", pinned: false, createdAt: "2026-12-21T00:00:00Z", createdByUuid: "u",
  error: null, imageMime: "image/png", imageUrl: "/api/design/snapshots/s1/image", imageReduced: false, ...over,
});
const link = (over: Record<string, unknown> = {}) => ({
  uuid: "l1", projectUuid: "proj", proposalUuid: PROPOSAL, documentUuid: null, providerId: "fake", externalId: "fake-file-1", kind: "file",
  url: "https://fake-design.example/file/fake-file-1", title: "Checkout flow", createdByUuid: "u", createdAt: "2026-12-21T00:00:00Z",
  latestSnapshot: snap(), pinnedSnapshot: null, ...over,
});
const provider = (over: Record<string, unknown> = {}, caps: Record<string, unknown> = {}) => ({
  id: "fake", displayName: "Fake design provider", enabled: true, credential: linked,
  capabilities: { snapshot: ["image"], listAssets: true, embed: true, liveSession: true, create: true, ...caps }, ...over,
});

const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status });
const fail = (code: string, message = "boom", status = 400) => new Response(JSON.stringify({ success: false, error: { code, message } }), { status });

interface World {
  links: unknown[];
  providers: unknown[];
  session?: () => Response;
  preview?: () => Response;
  assets?: () => Response;
  onWrite?: (url: string, init: RequestInit) => Response | undefined;
}
function setup(world: World) {
  authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = String(url);
    if (init?.method && init.method !== "GET") {
      const custom = world.onWrite?.(path, init);
      if (custom) return custom;
      if (path.endsWith("/session")) return world.session?.() ?? ok({ editorUrl: "https://fake-design.example/file/fake-file-1/edit", embedUrl: null });
      return ok({});
    }
    if (path.endsWith("/assets")) return world.assets?.() ?? ok({ assets: [] });
    if (path.endsWith("/preview")) return world.preview?.() ?? ok({ embedUrl: null });
    if (path.startsWith("/api/design/providers")) return ok({ canConfigure: false, credentialStorage: true, providers: world.providers });
    if (path.startsWith("/api/design/links")) return ok({ links: world.links });
    throw new Error(`unexpected request ${path}`);
  });
  return userEvent.setup();
}

const messages = { en, zh, ja, ko };
function mount(props: { canWrite: boolean; onLinksLoaded?: (count: number) => void; onLinksChanged?: () => void; reloadSignal?: number } = { canWrite: true }, locale: keyof typeof messages = "en") {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages[locale]}>
      <DesignsPanel proposalUuid={PROPOSAL} {...props} />
    </NextIntlClientProvider>,
  );
}
const writes = () => authFetch.mock.calls.filter(([, init]) => init?.method && init.method !== "GET").map(([url, init]) => [init.method, String(url), init.body ? JSON.parse(init.body) : undefined]);

beforeEach(() => {
  authFetch.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(cleanup);

describe("DesignsPanel", () => {
  it("shows long frame titles in full, so frames that share a beginning can be told apart", async () => {
    const titles = ["Light", "Dark"].map((theme) => `Checkout redesign for returning customers · Payment · ${theme}`);
    setup({ links: titles.map((title, i) => link({ uuid: `l${i}`, externalId: `f/${i}`, kind: "frame", title })), providers: [provider()] });
    mount();
    for (const title of titles) {
      const shown = await screen.findByText(title);
      expect(shown.className).toContain("wrap-anywhere");
      expect(shown.className).not.toMatch(/truncate|line-clamp/);
    }
  });

  describe("empty state", () => {
    it("invites a writer to link a design", async () => {
      setup({ links: [], providers: [provider()] });
      mount();
      expect(await screen.findByText(/No designs linked yet/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Link design" })).toBeInTheDocument();
    });

    it("shows a read-only user a plain empty message with no actions", async () => {
      setup({ links: [], providers: [provider()] });
      mount({ canWrite: false });
      expect(await screen.findByText("No designs are linked yet.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Link design" })).not.toBeInTheDocument();
    });
  });

  describe("linked state", () => {
    it("renders the latest snapshot image with a placeholder-free card and the write actions", async () => {
      setup({ links: [link()], providers: [provider()] });
      mount();
      const card = within(await screen.findByTestId("design-link"));
      expect(card.getByText("Checkout flow")).toBeInTheDocument();
      expect(card.getByText("Fake design provider · file")).toBeInTheDocument();
      expect(card.getByRole("img", { name: "Latest snapshot of Checkout flow" })).toHaveAttribute("src", "/api/design/snapshots/s1/image");
      expect(card.queryByTestId("design-placeholder")).not.toBeInTheDocument();
      for (const name of ["Open in editor", "Refresh", "Unlink"]) expect(card.getByRole("button", { name })).toBeInTheDocument();
      expect(card.queryByTestId("pin-badge")).not.toBeInTheDocument();
    });

    it("shows a placeholder when the link has no snapshot", async () => {
      setup({ links: [link({ latestSnapshot: null })], providers: [provider()] });
      mount();
      expect(await screen.findByTestId("design-placeholder")).toHaveTextContent("No preview yet");
    });

    it("uses a sandboxed iframe only when the session returns an embedUrl", async () => {
      setup({ links: [link()], providers: [provider()], session: () => ok({ editorUrl: "https://fake-design.example/file/fake-file-1/edit", embedUrl: "https://fake-design.example/file/fake-file-1/embed" }) });
      mount();
      const frame = await screen.findByTitle("Live preview of Checkout flow");
      expect(frame).toHaveAttribute("src", "https://fake-design.example/file/fake-file-1/embed");
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
      expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
      expect(screen.queryByRole("img", { name: /Latest snapshot/ })).not.toBeInTheDocument();
    });

    it.each([
      ["openpencil", "https://pencil.example", "https://pencil.example", true, "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"],
      ["openpencil", "https://pencil.example", "https://pencil.example", false, "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"],
      ["openpencil", "https://pencil.example:8640", "https://pencil.example", true, "allow-scripts"],
      ["openpencil", window.location.origin, window.location.origin, false, "allow-scripts"],
      ["openpencil", "https://pencil.example", undefined, true, "allow-scripts"],
      ["fake", "https://pencil.example", "https://pencil.example", true, "allow-scripts"],
    ] as const)("restricts real iframe origins to configured cross-origin OpenPencil previews %#",
      async (providerId, origin, embedOrigin, canWrite, sandbox) => {
        const preview = () => ok({ embedUrl: origin + "/embed/share/example#view", embedOrigin });
        setup({ links: [link({ providerId })], providers: [provider({ id: providerId })], session: preview, preview });
        mount({ canWrite });
        expect(await screen.findByTitle("Live preview of Checkout flow")).toHaveAttribute("sandbox", sandbox);
      });

    it("only opts in to sharing another writer's file after an explicit click", async () => {
      const session = vi.fn()
        .mockImplementationOnce(() => ok({ embedReason: "not_opened", embedUrl: null }))
        .mockImplementation(() => ok({ embedUrl: "https://pencil.example/embed/share/example#view", embedOrigin: "https://pencil.example" }));
      const user = setup({ links: [link({ providerId: "openpencil" })], providers: [provider({ id: "openpencil" }, { snapshot: [] })], session });
      mount();
      const share = await screen.findByRole("button", { name: "Share a view-only link for 90 days" });
      const calls = () => authFetch.mock.calls.filter(([path]) => path.endsWith("/session"));
      expect(calls()[0][1].headers).toBeUndefined();
      await user.click(share);
      await screen.findByTitle("Live preview of Checkout flow");
      expect(calls()[1][1].headers).toEqual({ "X-Design-Session": "share" });
    });

    it("waits for provider capabilities before offering Refresh", async () => {
      let finish!: (response: Response) => void;
      const pending = new Promise<Response>(resolve => { finish = resolve; });
      authFetch.mockImplementation(async (path: string) => path.endsWith("/providers") ? pending :
        path.endsWith("/session") ? ok({ embedUrl: null }) : ok({ links: [link()] }));
      mount();
      await screen.findByTestId("design-link");
      expect(screen.queryByRole("button", { name: "Refresh" })).not.toBeInTheDocument();
      finish(ok({ providers: [provider()] }));
      expect(await screen.findByRole("button", { name: "Refresh" })).toBeInTheDocument();
    });

    it("retries after the first editor save and refreshes a preview without requesting unsupported snapshots", async () => {
      const session = vi.fn()
        .mockImplementationOnce(() => ok({ embedReason: "not_saved", embedUrl: null }))
        .mockImplementation(() => ok({ embedUrl: "https://pencil.example/embed/share/example#view", embedOrigin: "https://pencil.example" }));
      const user = setup({ links: [link({ providerId: "openpencil" })], providers: [provider({ id: "openpencil" }, { snapshot: [] })], session });
      const { container } = mount();
      let returnedFromEditor = false;
      const observer = new MutationObserver(() => {
        // Simulate returning from the editor when the save hint first appears.
        if (!within(container).queryByText(/save once to see a preview/)) return;
        observer.disconnect();
        fireEvent.focus(window);
        returnedFromEditor = true;
      });
      observer.observe(container, { childList: true, subtree: true });
      try {
        await screen.findByTitle("Live preview of Checkout flow");
      } finally {
        observer.disconnect();
      }
      expect(returnedFromEditor).toBe(true);
      expect(session).toHaveBeenCalledTimes(2);
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(session).toHaveBeenCalledTimes(3));
      expect(writes().every(([, path]) => path.endsWith("/session"))).toBe(true);
    });

    it("keeps the snapshot image and renders no iframe when embedUrl is null", async () => {
      setup({ links: [link()], providers: [provider()] });
      mount();
      await screen.findByRole("img", { name: "Latest snapshot of Checkout flow" });
      await waitFor(() => expect(authFetch.mock.calls.some(([url]) => String(url).endsWith("/session"))).toBe(true));
      expect(document.querySelector("iframe")).toBeNull();
    });

    it("opens the editor URL from the session in a new tab", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const user = setup({ links: [link()], providers: [provider()] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Open in editor" }));
      await waitFor(() => expect(open).toHaveBeenCalledWith("https://fake-design.example/file/fake-file-1/edit", "_blank", "noopener,noreferrer"));
      open.mockRestore();
    });

    it("opens the editor from the loaded session without a second session request", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const user = setup({ links: [link()], providers: [provider()] });
      mount();
      const sessions = () => authFetch.mock.calls.filter(([url]) => String(url).endsWith("/session")).length;
      await waitFor(() => expect(sessions()).toBe(1));
      await user.click(screen.getByRole("button", { name: "Open in editor" }));
      await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
      expect(sessions()).toBe(1);
      open.mockRestore();
    });

    it("does not ask for a session when the provider cannot embed, but still opens the editor on click", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const user = setup({ links: [link()], providers: [provider({}, { embed: false })] });
      mount();
      await screen.findByRole("img", { name: /Latest snapshot/ });
      expect(writes()).toEqual([]);
      await user.click(screen.getByRole("button", { name: "Open in editor" }));
      await waitFor(() => expect(open).toHaveBeenCalledWith("https://fake-design.example/file/fake-file-1/edit", "_blank", "noopener,noreferrer"));
      open.mockRestore();
    });

    it("opens a blank tab on click and navigates it once the editor URL arrives", async () => {
      const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
      const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
      const user = setup({ links: [link()], providers: [provider({}, { embed: false })] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Open in editor" }));
      await waitFor(() => expect(tab.location.href).toBe("https://fake-design.example/file/fake-file-1/edit"));
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith("", "_blank");
      expect(tab.opener).toBeNull();
      open.mockRestore();
    });

    it("closes the blank tab when the editor URL cannot be fetched", async () => {
      const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
      const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
      const user = setup({ links: [link()], providers: [provider({}, { embed: false })], session: () => fail("DESIGN_EDITOR_NOT_OPEN", "closed", 409) });
      mount();
      await user.click(await screen.findByRole("button", { name: "Open in editor" }));
      await waitFor(() => expect(tab.close).toHaveBeenCalled());
      expect(tab.location.href).toBe("");
      open.mockRestore();
    });

    it("clears a failed session's message once a later session loads", async () => {
      let fail1 = true;
      const world: World = { links: [link()], providers: [provider()], session: () => (fail1 ? fail("DESIGN_TIMEOUT", "slow", 504) : ok({ editorUrl: "https://fake-design.example/e", embedUrl: "https://fake-design.example/embed" })) };
      const user = setup(world);
      mount();
      expect(await screen.findByText(/Live preview unavailable/)).toBeInTheDocument();
      fail1 = false;
      world.links = [link({ latestSnapshot: snap({ uuid: "s9", imageUrl: "/api/design/snapshots/s9/image" }) })];
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await screen.findByTitle("Live preview of Checkout flow");
      expect(screen.queryByText(/Live preview unavailable/)).not.toBeInTheDocument();
    });

    it("loads a fresh session after a refresh produces a new snapshot", async () => {
      const world: World = { links: [link()], providers: [provider()] };
      const user = setup(world);
      mount();
      const sessions = () => authFetch.mock.calls.filter(([url]) => String(url).endsWith("/session")).length;
      await waitFor(() => expect(sessions()).toBe(1));
      world.links = [link({ latestSnapshot: snap({ uuid: "s9", imageUrl: "/api/design/snapshots/s9/image" }) })];
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(sessions()).toBe(2));
    });

    it("takes a manual snapshot on Refresh and reloads the list", async () => {
      const user = setup({ links: [link()], providers: [provider()] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Snapshot refreshed"));
      expect(writes()).toContainEqual(["POST", "/api/design/links/l1/snapshot", undefined]);
      await waitFor(() => expect(authFetch.mock.calls.filter(([url]) => String(url).startsWith("/api/design/links?"))).toHaveLength(2));
    });

    it("tells the proposal's checklist after a change to its links or snapshots, and says nothing for a document", async () => {
      const changed = vi.fn<(event: Event) => void>();
      window.addEventListener(PROPOSAL_DESIGN_CHANGED, changed);
      try {
        const user = setup({ links: [link()], providers: [provider()] });
        mount();
        await user.click(await screen.findByRole("button", { name: "Refresh" }));
        await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
        await user.click(screen.getByRole("button", { name: "Unlink" }));
        await user.click(screen.getByRole("button", { name: "Confirm unlink" }));
        await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));

        cleanup();
        changed.mockClear();
        render(
          <NextIntlClientProvider locale="en" messages={en}>
            <DesignsPanel documentUuid="d-1" canWrite />
          </NextIntlClientProvider>,
        );
        await user.click(await screen.findByRole("button", { name: "Refresh" }));
        await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(3));
        await waitFor(() => expect(authFetch.mock.calls.filter(([url]) => String(url).startsWith("/api/design/links?documentUuid=d-1"))).toHaveLength(2));
        expect(changed).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener(PROPOSAL_DESIGN_CHANGED, changed);
      }
    });

    it("unlinks only after a confirming click", async () => {
      const user = setup({ links: [link()], providers: [provider()] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Unlink" }));
      expect(writes().some(([method]) => method === "DELETE")).toBe(false);
      await user.click(screen.getByRole("button", { name: "Confirm unlink" }));
      await waitFor(() => expect(writes()).toContainEqual(["DELETE", "/api/design/links/l1", undefined]));
      expect(toast.success).toHaveBeenCalledWith("Design unlinked");
    });
  });

  describe("frame picker", () => {
    const assets = ["Cart", "Checkout", "Confirmation"].map((title, i) => ({
      providerId: "fake", kind: "frame", title, externalId: `fake-file-1/frame-${i}`,
    }));

    it("lists frames on demand and links each selection to the current target", async () => {
      const user = setup({ links: [link()], providers: [provider()], assets: () => ok({ assets }) });
      mount();
      const button = await screen.findByRole("button", { name: "Add frames" });
      expect(authFetch.mock.calls.some(([url]) => url.endsWith("/assets"))).toBe(false);
      await user.click(button);
      const dialog = within(await screen.findByRole("dialog"));
      expect(authFetch).toHaveBeenCalledWith("/api/design/links/l1/assets", { cache: "no-store" });
      const submit = dialog.getByRole("button", { name: "Link selected" });
      expect(submit).toBeDisabled();
      await user.click(await dialog.findByRole("checkbox", { name: "Cart" }));
      await user.click(dialog.getByRole("checkbox", { name: "Confirmation" }));
      await user.click(submit);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(writes().filter(([, url]) => url === "/api/design/links")).toEqual(
        [assets[0], assets[2]].map(({ externalId }) => ["POST", "/api/design/links", { proposalUuid: PROPOSAL, providerId: "fake", url: externalId }]),
      );
      expect(authFetch.mock.calls.filter(([url]) => url.startsWith("/api/design/links?"))).toHaveLength(2);
    });

    it("skips linked frames and retries only unfinished links after a partial failure", async () => {
      const existing = link({ uuid: "l2", ...assets[0] });
      let failOnce = true;
      const user = setup({
        links: [link(), existing], providers: [provider()], assets: () => ok({ assets }),
        onWrite: (url, init) => {
          if (url === "/api/design/links" && JSON.parse(String(init.body)).url === assets[2].externalId && failOnce) {
            failOnce = false;
            return fail("DESIGN_TIMEOUT");
          }
        },
      });
      mount();
      await user.click(await screen.findByRole("button", { name: "Add frames" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(await dialog.findByRole("checkbox", { name: "Cart" })).toBeDisabled();
      await user.click(dialog.getByRole("checkbox", { name: "Checkout" }));
      await user.click(dialog.getByRole("checkbox", { name: "Confirmation" }));
      const submit = dialog.getByRole("button", { name: "Link selected" });
      await user.click(submit);
      expect(await dialog.findByRole("alert")).toHaveTextContent("The design tool took too long to respond.");
      await user.click(submit);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(writes().filter(([, url]) => url === "/api/design/links").map(([, , data]) => data.url))
        .toEqual([assets[1].externalId, assets[2].externalId, assets[2].externalId]);
    });

    it("does not offer the picker on frame links or for providers without listing", async () => {
      setup({ links: [link({ kind: "frame" }), link({ uuid: "l2", providerId: "legacy" })], providers: [provider(), provider({ id: "legacy" }, { listAssets: false })] });
      mount();
      await screen.findAllByTestId("design-link");
      expect(screen.queryByRole("button", { name: "Add frames" })).not.toBeInTheDocument();
      expect(screen.getByText("Frame links show snapshots only.")).toBeInTheDocument();
      expect(writes().some(([, url]) => url === "/api/design/links/l1/session")).toBe(false);
    });

    it("shows an empty state when there are no frames", async () => {
      const user = setup({ links: [link()], providers: [provider()] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Add frames" }));
      expect(await screen.findByText("This file has no frames.")).toBeInTheDocument();
    });

    it.each([
      ["en", "Add frames", /No frames sit directly on a page or in a section of this file\. To link a nested frame or a component, choose Link design and paste the file's address followed by #node= and the layer ID, for example #node=12:34\./],
      ["zh", "添加画框", /没有直接位于页面或分区中的画框。要关联嵌套画框或组件.*#node=12:34/],
      ["ja", "フレームを追加", /ページまたはセクションに直接置かれたフレームがありません。ネストされたフレームやコンポーネントをリンクするには.*#node=12:34/],
      ["ko", "프레임 추가", /페이지나 섹션에 직접 놓인 프레임이 없습니다\. 중첩된 프레임이나 컴포넌트를 연결하려면.*#node=12:34/],
    ] as const)("tells an OpenPencil user in %s how to link a nested frame or a component when the list is empty", async (locale, button, text) => {
      const user = setup({ links: [link({ providerId: "openpencil" })], providers: [provider({ id: "openpencil" })] });
      mount({ canWrite: true }, locale);
      await user.click(await screen.findByRole("button", { name: button }));
      expect(await screen.findByText(text)).toBeInTheDocument();
    });
  });

  describe("preview grants", () => {
    it("loads an existing preview for a reader without posting to the session route", async () => {
      const embedUrl = "https://fake-design.example/embed#view";
      setup({ links: [link()], providers: [provider({ credential: unlinked })], preview: () => ok({ embedUrl }) });
      mount({ canWrite: false });
      expect(await screen.findByTitle("Live preview of Checkout flow")).toHaveAttribute("src", embedUrl);
      expect(authFetch).toHaveBeenCalledWith("/api/design/links/l1/preview", { cache: "no-store" });
      expect(writes()).toEqual([]);
    });

    it("explains an unopened preview and keeps the snapshot for readers", async () => {
      setup({ links: [link()], providers: [provider()], preview: () => ok({ embedUrl: null, embedReason: "not_opened" }) });
      mount({ canWrite: false });
      expect(await screen.findByText("A designer needs to open this file before a live preview is available.")).toBeInTheDocument();
      expect(screen.getByRole("img", { name: /Latest snapshot/ })).toBeInTheDocument();
      expect(writes()).toEqual([]);
    });

    it.each([true, false])("retries a pending preview on the same route with canWrite=%s", async canWrite => {
      let attempts = 0;
      setup({ links: [link()], providers: [provider()], [canWrite ? "session" : "preview"]: () => ++attempts === 1
        ? ok({ embedPending: true, embedReason: "pending", embedUrl: null })
        : ok({ embedUrl: "https://fake-design.example/embed" }) });
      mount({ canWrite });
      expect(await screen.findByText("Preparing live preview…")).toBeInTheDocument();
      await screen.findByTitle("Live preview of Checkout flow", {}, { timeout: 2500 });
      expect(attempts).toBe(2);
      if (!canWrite) expect(writes()).toEqual([]);
      expect(screen.queryByText("Preparing live preview…")).not.toBeInTheDocument();
    });

    it("explains how to preview an unsaved file while keeping the snapshot fallback", async () => {
      setup({ links: [link()], providers: [provider()], session: () => ok({ embedUrl: null, embedReason: "not_saved" }) });
      mount();
      expect(await screen.findByText("Open it in the editor and save once to see a preview.")).toBeInTheDocument();
      expect(screen.getByRole("img", { name: /Latest snapshot/ })).toBeInTheDocument();
    });
  });

  it("shows the saved version time separately for the latest snapshot and its pin", async () => {
    const sourceSavedAt = "2026-12-18T13:12:00.000Z";
    const pinned = snap({ uuid: "s2", pinned: true, trigger: "proposal_submit", sourceSavedAt });
    setup({ links: [link({ pinnedSnapshot: pinned, latestSnapshot: snap({ sourceSavedAt: null }) })], providers: [provider()] });
    mount();
    expect(await screen.findByText("Save time unknown")).toBeInTheDocument();
    expect(screen.getByText(/Design saved/).closest("time")).toHaveAttribute("datetime", sourceSavedAt);
    expect(document.querySelectorAll("time")).toHaveLength(1);
  });

  it("shows a snapshot that is also the current pin only once", async () => {
    const snapshot = snap({ pinned: true, trigger: "proposal_approve", sourceSavedAt: "2026-12-10T13:12:00Z" });
    setup({ links: [link({ pinnedSnapshot: snapshot, latestSnapshot: snapshot })], providers: [provider()] });
    mount();
    expect(await screen.findAllByText(/Design saved/)).toHaveLength(1);
  });

  describe("reduced image", () => {
    const note = "Image reduced to fit the size limit. Fine detail may be hard to read.";

    it("says under the image that it was reduced, to writers and readers", async () => {
      setup({ links: [link({ latestSnapshot: snap({ imageReduced: true }) })], providers: [provider()] });
      const view = mount();
      expect(await screen.findByTestId("image-reduced-note")).toHaveTextContent(note);
      expect(screen.getByRole("img", { name: /Latest snapshot/ })).toBeInTheDocument();
      view.unmount();
      mount({ canWrite: false });
      expect(await screen.findByText(note)).toBeInTheDocument();
    });

    it("says nothing for an image stored at full size", async () => {
      setup({ links: [link()], providers: [provider()] });
      mount();
      expect(await screen.findByRole("img", { name: /Latest snapshot/ })).toBeInTheDocument();
      expect(screen.queryByTestId("image-reduced-note")).not.toBeInTheDocument();
    });

    it("follows the image on screen: the pinned one when the latest snapshot failed", async () => {
      const failed = snap({ uuid: "s3", imageMime: null, imageUrl: null, error: "timeout: Design provider timed out" });
      const pinned = (imageReduced: boolean) => snap({ uuid: "s2", pinned: true, trigger: "proposal_approve", imageUrl: "/api/design/snapshots/s2/image", imageReduced });
      setup({ links: [link({ pinnedSnapshot: pinned(true), latestSnapshot: failed })], providers: [provider()] });
      const view = mount();
      expect(await screen.findByText(note)).toBeInTheDocument();
      view.unmount();
      // A reduced pin is not on screen while a newer full-size snapshot is.
      setup({ links: [link({ pinnedSnapshot: pinned(true), latestSnapshot: snap() })], providers: [provider()] });
      mount();
      expect(await screen.findByTestId("pin-badge")).toBeInTheDocument();
      expect(screen.queryByText(note)).not.toBeInTheDocument();
    });

    it("says nothing while the live preview is shown, or when the reduced snapshot has no image on screen", async () => {
      const reduced = snap({ imageReduced: true });
      setup({ links: [link({ latestSnapshot: reduced })], providers: [provider()], session: () => ok({ editorUrl: "https://fake-design.example/file/fake-file-1/edit", embedUrl: "https://fake-design.example/file/fake-file-1/embed" }) });
      const view = mount();
      expect(await screen.findByTitle("Live preview of Checkout flow")).toBeInTheDocument();
      expect(screen.queryByText(note)).not.toBeInTheDocument();
      view.unmount();
      setup({ links: [link({ latestSnapshot: snap({ imageReduced: true, imageMime: null, imageUrl: null }) })], providers: [provider()] });
      mount();
      expect(await screen.findByTestId("design-placeholder")).toBeInTheDocument();
      expect(screen.queryByText(note)).not.toBeInTheDocument();
    });

    it.each([
      ["zh", "图片已缩小以符合大小限制，细节可能不易辨认。"],
      ["ja", "サイズ上限に合わせて画像を縮小しています。細部が見づらい場合があります。"],
      ["ko", "크기 제한에 맞춰 이미지를 축소했습니다. 세부 내용이 잘 보이지 않을 수 있습니다."],
    ] as const)("shows the note in %s", async (locale, text) => {
      setup({ links: [link({ latestSnapshot: snap({ imageReduced: true }) })], providers: [provider()] });
      mount({ canWrite: true }, locale);
      expect(await screen.findByTestId("image-reduced-note")).toHaveTextContent(text);
    });
  });

  describe("pinned state", () => {
    it("shows the pin badge with its trigger", async () => {
      const pinned = snap({ uuid: "s2", pinned: true, trigger: "proposal_approve" });
      setup({ links: [link({ pinnedSnapshot: pinned })], providers: [provider()] });
      mount();
      expect(await screen.findByTestId("pin-badge")).toHaveTextContent("Pinned · on approval");
    });

    it("labels a submit pin and falls back to the pinned image when the latest snapshot has none", async () => {
      const pinned = snap({ uuid: "s2", pinned: true, trigger: "proposal_submit", imageUrl: "/api/design/snapshots/s2/image" });
      const failed = snap({ uuid: "s3", imageMime: null, imageUrl: null, error: "timeout: Design provider timed out" });
      setup({ links: [link({ pinnedSnapshot: pinned, latestSnapshot: failed })], providers: [provider()] });
      mount();
      expect(await screen.findByTestId("pin-badge")).toHaveTextContent("Pinned · on submit");
      expect(screen.getByRole("img", { name: /Latest snapshot/ })).toHaveAttribute("src", "/api/design/snapshots/s2/image");
    });
  });

  it("shows the placeholder, not the pinned image, when the latest snapshot succeeded without an image", async () => {
    const pinned = snap({ uuid: "s2", pinned: true, trigger: "proposal_submit", imageUrl: "/api/design/snapshots/s2/image" });
    const tokensOnly = snap({ uuid: "s3", imageMime: null, imageUrl: null });
    setup({ links: [link({ pinnedSnapshot: pinned, latestSnapshot: tokensOnly })], providers: [provider()] });
    mount();
    expect(await screen.findByTestId("design-placeholder")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Latest snapshot/ })).not.toBeInTheDocument();
  });

  describe("error states", () => {
    it("shows a retryable message when the links cannot be loaded", async () => {
      let failing = true;
      authFetch.mockImplementation(async (url: string) => {
        if (String(url).startsWith("/api/design/providers")) return ok({ providers: [provider()] });
        return failing ? fail("INTERNAL_ERROR", "x", 500) : ok({ links: [] });
      });
      const user = userEvent.setup();
      mount();
      expect(await screen.findByRole("alert")).toHaveTextContent("The request failed. Try again.");
      failing = false;
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText(/No designs linked yet/)).toBeInTheDocument();
    });

    it("shows the failure of the last snapshot on the card", async () => {
      const failed = snap({ imageMime: null, imageUrl: null, error: "auth: Fake provider rejected the credential" });
      setup({ links: [link({ latestSnapshot: failed })], providers: [provider()] });
      mount();
      expect(await screen.findByRole("alert")).toHaveTextContent("The last snapshot failed: auth: Fake provider rejected the credential");
    });

    it("reports a provider failure on Refresh as a toast and still reloads", async () => {
      const user = setup({ links: [link()], providers: [provider()], onWrite: (url) => (url.endsWith("/snapshot") ? fail("DESIGN_AUTH", "no token", 403) : undefined) });
      mount();
      await user.click(await screen.findByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The design tool rejected your token or none is linked. Check My design tokens."));
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("explains when the editor is not open", async () => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const user = setup({ links: [link()], providers: [provider()], session: () => fail("DESIGN_EDITOR_NOT_OPEN", "closed", 409) });
      mount();
      expect(await screen.findByText(/Live preview unavailable: Open the design in a signed-in editor first\./)).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Open in editor" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Open the design in a signed-in editor first."));
      expect(open.mock.calls.every(([url]) => url === "")).toBe(true);
      open.mockRestore();
    });
  });

  describe("permissions and credentials", () => {
    it("shows previews but no write actions to a read-only user, and never asks for a session", async () => {
      setup({ links: [link({ pinnedSnapshot: snap({ pinned: true, trigger: "proposal_submit" }) })], providers: [provider({ credential: unlinked })] });
      mount({ canWrite: false });
      const card = within(await screen.findByTestId("design-link"));
      expect(card.getByRole("img", { name: /Latest snapshot/ })).toBeInTheDocument();
      expect(card.getByTestId("pin-badge")).toBeInTheDocument();
      for (const name of ["Open in editor", "Refresh", "Unlink", "Add frames"]) expect(card.queryByRole("button", { name })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Link design" })).not.toBeInTheDocument();
      expect(screen.queryByRole("note")).not.toBeInTheDocument();
      expect(writes()).toEqual([]);
    });

    it("prompts a writer without a credential to link a token", async () => {
      setup({ links: [link()], providers: [provider({ credential: unlinked })] });
      mount();
      const note = await screen.findByRole("note");
      expect(note).toHaveTextContent("You have not linked a design token yet");
      expect(within(note).getByRole("link", { name: "Add your token under My design tokens." })).toHaveAttribute("href", "/settings/design-plugins");
    });

    it("does not prompt a writer who has a credential", async () => {
      setup({ links: [link()], providers: [provider()] });
      mount();
      await screen.findByTestId("design-link");
      expect(screen.queryByRole("note")).not.toBeInTheDocument();
    });
  });

  describe("Link design dialog", () => {
    it("links a pasted URL to the proposal through the selected provider", async () => {
      const user = setup({ links: [], providers: [provider()] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.type(dialog.getByLabelText("Design URL or ID"), "https://fake-design.example/file/abc");
      await user.click(dialog.getByRole("button", { name: "Link" }));
      await waitFor(() => expect(writes()).toContainEqual(["POST", "/api/design/links", { proposalUuid: PROPOSAL, providerId: "fake", url: "https://fake-design.example/file/abc" }]));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });

    it("offers Create new file when the provider can create, and links the created file", async () => {
      const user = setup({ links: [], providers: [provider()] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.type(dialog.getByLabelText("Or create a new file"), "Checkout mockups");
      await user.click(dialog.getByRole("button", { name: "Create new file" }));
      await waitFor(() => expect(writes()).toContainEqual(["POST", "/api/design/links/create", { proposalUuid: PROPOSAL, providerId: "fake", title: "Checkout mockups" }]));
    });

    it("reloads the list after linking so the new link appears", async () => {
      const world: World = { links: [], providers: [provider()] };
      const user = setup(world);
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      world.links = [link({ title: "Checkout mockups" })];
      await user.type(dialog.getByLabelText("Or create a new file"), "Checkout mockups");
      await user.click(dialog.getByRole("button", { name: "Create new file" }));
      expect(await screen.findByText("Checkout mockups")).toBeInTheDocument();
    });

    it("hides Create new file when the provider cannot create", async () => {
      const user = setup({ links: [], providers: [provider({}, { create: false })] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByLabelText("Design URL or ID")).toBeInTheDocument();
      expect(dialog.queryByRole("button", { name: "Create new file" })).not.toBeInTheDocument();
      expect(dialog.queryByLabelText("Or create a new file")).not.toBeInTheDocument();
    });

    it("only offers enabled providers and says so when there are none", async () => {
      const user = setup({ links: [], providers: [provider({ enabled: false })] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      expect(await screen.findByText(/No design provider is enabled yet/)).toBeInTheDocument();
    });

    it("keeps the dialog open and shows the provider's failure", async () => {
      const user = setup({ links: [], providers: [provider()], onWrite: (url) => (url === "/api/design/links" ? fail("DESIGN_NOT_FOUND", "nope", 404) : undefined) });
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.type(dialog.getByLabelText("Design URL or ID"), "missing-1");
      await user.click(dialog.getByRole("button", { name: "Link" }));
      expect(await dialog.findByRole("alert")).toHaveTextContent("The design tool could not find that design.");
    });

    it("says the providers could not be loaded instead of claiming none is enabled", async () => {
      authFetch.mockImplementation(async (url: string) => {
        if (String(url).startsWith("/api/design/providers")) return fail("INTERNAL_ERROR", "x", 500);
        return ok({ links: [] });
      });
      const user = userEvent.setup();
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      expect(await screen.findByText(/Could not load the design providers/)).toBeInTheDocument();
      expect(screen.queryByText(/No design provider is enabled yet/)).not.toBeInTheDocument();
    });

    it("retries the provider list when the dialog is opened again", async () => {
      let failing = true;
      authFetch.mockImplementation(async (url: string) => {
        if (String(url).startsWith("/api/design/providers")) return failing ? fail("INTERNAL_ERROR", "x", 500) : ok({ providers: [provider()] });
        return ok({ links: [] });
      });
      const user = userEvent.setup();
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      expect(await screen.findByText(/Could not load the design providers/)).toBeInTheDocument();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      failing = false;
      await user.click(screen.getByRole("button", { name: "Link design" }));
      expect(await screen.findByLabelText("Design URL or ID")).toBeInTheDocument();
    });

    it("prompts for a token inside the dialog when the chosen provider has none", async () => {
      const user = setup({ links: [], providers: [provider({ credential: unlinked })] });
      mount();
      await user.click(await screen.findByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByRole("note")).toHaveTextContent("You have not linked a token for Fake design provider yet");
    });
  });

  describe("telling its caller", () => {
    it("reports the number of links each time the list arrives, and a change before the list reloads", async () => {
      const world: World = { links: [link()], providers: [provider()] };
      world.onWrite = (_url, init) => { if (init.method === "DELETE") world.links = []; return undefined; };
      const user = setup(world);
      const onLinksLoaded = vi.fn();
      const onLinksChanged = vi.fn();
      mount({ canWrite: true, onLinksLoaded, onLinksChanged });
      await screen.findByTestId("design-link");
      expect(onLinksLoaded.mock.calls).toEqual([[1]]);
      expect(onLinksChanged).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Unlink" }));
      await user.click(screen.getByRole("button", { name: "Confirm unlink" }));
      await waitFor(() => expect(onLinksLoaded.mock.calls).toEqual([[1], [0]]));
      expect(onLinksChanged).toHaveBeenCalledTimes(1);
    });

    it("loads its list again when the caller's reload signal changes, and not for the first value or the same one", async () => {
      const world: World = { links: [link()], providers: [provider()] };
      setup(world);
      const lists = () => authFetch.mock.calls.filter(([url]) => String(url).startsWith("/api/design/links?")).length;
      const onLinksLoaded = vi.fn();
      const panel = (reloadSignal: number, proposalUuid = PROPOSAL) => (
        <NextIntlClientProvider locale="en" messages={en}>
          <DesignsPanel proposalUuid={proposalUuid} canWrite onLinksLoaded={onLinksLoaded} reloadSignal={reloadSignal} />
        </NextIntlClientProvider>
      );
      const view = render(panel(3));
      await screen.findByTestId("design-link");
      expect(lists()).toBe(1);
      view.rerender(panel(3));
      expect(lists()).toBe(1);

      world.links = [];
      view.rerender(panel(4));
      await waitFor(() => expect(screen.queryByTestId("design-link")).not.toBeInTheDocument());
      expect(lists()).toBe(2);
      expect(onLinksLoaded.mock.calls).toEqual([[1], [0]]);

      // A signal it has answered is not answered again when the panel has another reason to load: one request, not two.
      view.rerender(panel(4, "p-2"));
      await waitFor(() => expect(lists()).toBe(3));
      await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      expect(lists()).toBe(3);
    });

    it("loads no list and draws no new row once its caller has closed it", async () => {
      const answers: (() => void)[] = [];
      const providers: (() => void)[] = [];
      authFetch.mockImplementation(async (url: string) => {
        const path = String(url);
        if (path.startsWith("/api/design/providers")) return new Promise<Response>((resolve) => providers.push(() => resolve(ok({ providers: [provider()] }))));
        if (path.startsWith("/api/design/links?")) return new Promise<Response>((resolve) => answers.push(() => resolve(ok({ links: [link()] }))));
        return ok({ embedUrl: null });
      });
      const toDesignTool = () => authFetch.mock.calls.filter(([url]) => /\/(session|preview)$/.test(String(url))).length;
      const onLinksLoaded = vi.fn();
      const panel = (closed: boolean, reloadSignal: number) => (
        <NextIntlClientProvider locale="en" messages={en}>
          <DesignsPanel proposalUuid={PROPOSAL} canWrite onLinksLoaded={onLinksLoaded} reloadSignal={reloadSignal} closed={closed} />
        </NextIntlClientProvider>
      );
      const view = render(panel(false, 0));
      await waitFor(() => expect(answers).toHaveLength(1));
      await waitFor(() => expect(providers).toHaveLength(1));

      view.rerender(panel(true, 0));
      await act(async () => { answers[0](); providers[0](); await new Promise((done) => setTimeout(done, 20)); });
      expect(onLinksLoaded).not.toHaveBeenCalled();
      expect(screen.queryByTestId("design-link")).not.toBeInTheDocument();

      view.rerender(panel(true, 1));
      await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      expect(answers).toHaveLength(1);
      expect(toDesignTool()).toBe(0);
    });

    it("starts no design session for its rows when the provider list arrives after it was closed", async () => {
      const providers: (() => void)[] = [];
      authFetch.mockImplementation(async (url: string) => {
        const path = String(url);
        if (path.startsWith("/api/design/providers")) return new Promise<Response>((resolve) => providers.push(() => resolve(ok({ providers: [provider()] }))));
        if (path.startsWith("/api/design/links?")) return ok({ links: [link()] });
        return ok({ embedUrl: null });
      });
      const toDesignTool = () => authFetch.mock.calls.filter(([url]) => /\/(session|preview)$/.test(String(url))).length;
      const panel = (closed: boolean) => (
        <NextIntlClientProvider locale="en" messages={en}>
          <DesignsPanel proposalUuid={PROPOSAL} canWrite closed={closed} />
        </NextIntlClientProvider>
      );
      const view = render(panel(false));
      await screen.findByTestId("design-link");
      view.rerender(panel(true));
      await act(async () => { providers[0](); await new Promise((done) => setTimeout(done, 20)); });
      expect(screen.getByTestId("design-link")).toBeInTheDocument();
      expect(toDesignTool()).toBe(0);
    });

    it("draws no live preview when the session answer arrives after it was closed", async () => {
      const sessions: (() => void)[] = [];
      authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        const path = String(url);
        if (path.startsWith("/api/design/providers")) return ok({ providers: [provider()] });
        if (path.startsWith("/api/design/links?")) return ok({ links: [link()] });
        if (init?.method === "POST" && path.endsWith("/session")) return new Promise<Response>((resolve) => sessions.push(() => resolve(ok({ embedUrl: "https://fake-design.example/embed" }))));
        throw new Error(`unexpected request ${path}`);
      });
      const panel = (closed: boolean) => (
        <NextIntlClientProvider locale="en" messages={en}>
          <DesignsPanel proposalUuid={PROPOSAL} canWrite closed={closed} />
        </NextIntlClientProvider>
      );
      const view = render(panel(false));
      await waitFor(() => expect(sessions).toHaveLength(1));
      view.rerender(panel(true));
      await act(async () => { sessions[0](); await new Promise((done) => setTimeout(done, 20)); });
      expect(screen.getByTestId("design-link")).toBeInTheDocument();
      expect(screen.queryByTitle("Live preview of Checkout flow")).not.toBeInTheDocument();
      expect(sessions).toHaveLength(1);
    });

    it("does not retry a pending preview after it was closed, and keeps what the row shows", async () => {
      let attempts = 0;
      setup({ links: [link()], providers: [provider()], session: () => { attempts++; return ok({ embedPending: true, embedReason: "pending", embedUrl: null }); } });
      const panel = (closed: boolean) => (
        <NextIntlClientProvider locale="en" messages={en}>
          <DesignsPanel proposalUuid={PROPOSAL} canWrite closed={closed} />
        </NextIntlClientProvider>
      );
      const view = render(panel(false));
      expect(await screen.findByText("Preparing live preview…")).toBeInTheDocument();
      expect(attempts).toBe(1);
      view.rerender(panel(true));
      // The first retry would fall due after one second.
      await act(async () => { await new Promise((done) => setTimeout(done, 1300)); });
      expect(attempts).toBe(1);
      expect(screen.getByText("Preparing live preview…")).toBeInTheDocument();
    });

    it("reports no list that was on its way when it went", async () => {
      const answers: (() => void)[] = [];
      authFetch.mockImplementation(async (url: string) => {
        const path = String(url);
        if (path.startsWith("/api/design/providers")) return ok({ providers: [provider()] });
        if (path.startsWith("/api/design/links?")) return new Promise<Response>((resolve) => answers.push(() => resolve(ok({ links: [link()] }))));
        return ok({ embedUrl: null });
      });
      const onLinksLoaded = vi.fn();
      const view = mount({ canWrite: true, onLinksLoaded });
      await waitFor(() => expect(answers).toHaveLength(1));
      view.unmount();
      await act(async () => { answers[0](); await new Promise((done) => setTimeout(done, 20)); });
      expect(onLinksLoaded).not.toHaveBeenCalled();
    });

    it("asks for no list after it went, when a change ends only then, and still tells of the change", async () => {
      const { promise: unlinkDone, resolve: finishUnlink } = Promise.withResolvers<void>();
      let listRequests = 0;
      authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        const path = String(url);
        if (init?.method === "DELETE") { await unlinkDone; return ok({}); }
        if (path.startsWith("/api/design/providers")) return ok({ providers: [provider()] });
        if (path.startsWith("/api/design/links?")) { listRequests++; return ok({ links: [link()] }); }
        return ok({ embedUrl: null });
      });
      const user = userEvent.setup();
      const onLinksLoaded = vi.fn();
      const onLinksChanged = vi.fn();
      const view = mount({ canWrite: true, onLinksLoaded, onLinksChanged });
      await screen.findByTestId("design-link");
      await user.click(screen.getByRole("button", { name: "Unlink" }));
      await user.click(screen.getByRole("button", { name: "Confirm unlink" }));
      view.unmount();
      await act(async () => { finishUnlink(); await new Promise((done) => setTimeout(done, 20)); });
      expect(onLinksChanged).toHaveBeenCalledTimes(1);
      expect(listRequests).toBe(1);
      expect(onLinksLoaded).toHaveBeenCalledTimes(1);
    });

    it("loads and reports once when React mounts it twice, as StrictMode does in development", async () => {
      setup({ links: [link()], providers: [provider()] });
      const onLinksLoaded = vi.fn();
      render(
        <StrictMode>
          <NextIntlClientProvider locale="en" messages={en}>
            <DesignsPanel proposalUuid={PROPOSAL} canWrite onLinksLoaded={onLinksLoaded} />
          </NextIntlClientProvider>
        </StrictMode>,
      );
      await screen.findByTestId("design-link");
      await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      expect(onLinksLoaded.mock.calls).toEqual([[1]]);
    });
  });

  it("renders in another locale", async () => {
    setup({ links: [], providers: [provider()] });
    mount({ canWrite: true }, "zh");
    expect(await screen.findByRole("button", { name: "关联设计稿" })).toBeInTheDocument();
  });
});
