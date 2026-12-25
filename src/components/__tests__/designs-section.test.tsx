// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";

const { authFetch, toast, refresh } = vi.hoisted(() => ({ authFetch: vi.fn(), toast: { success: vi.fn(), error: vi.fn() }, refresh: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh }) }));
import { DesignsSection } from "../design-links/designs-section";

const PROPOSAL = "p-1";
const WAIVER_URL = `/api/proposals/${PROPOSAL}/design-waiver`;
const waiver = { waivedBy: { name: "Bill W" }, waivedAt: "2026-12-21T10:00:00Z", reason: "Copy change only." };
const credential = { linked: true, scope: "write", expiresAt: null, updatedAt: "2026-12-21T00:00:00Z" };
const provider = {
  id: "fake", displayName: "Fake design provider", enabled: true, credential,
  capabilities: { snapshot: ["image"], listAssets: true, embed: true, liveSession: true, create: true },
};
const link = (uuid: string, over: Record<string, unknown> = {}) => ({
  uuid, projectUuid: "proj", proposalUuid: PROPOSAL, documentUuid: null, providerId: "fake", externalId: `file-${uuid}`, kind: "file",
  url: `https://fake-design.example/file/${uuid}`, title: `Design ${uuid}`, createdByUuid: "u", createdAt: "2026-12-21T00:00:00Z",
  latestSnapshot: {
    uuid: `s-${uuid}`, linkUuid: uuid, trigger: "manual", pinned: false, createdAt: "2026-12-21T00:00:00Z", createdByUuid: "u",
    error: null, imageMime: "image/png", imageUrl: `/api/design/snapshots/s-${uuid}/image`, imageReduced: false,
  },
  pinnedSnapshot: null, ...over,
});

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
const fail = (code: string, status: number) => new Response(JSON.stringify({ success: false, error: { code, message: "boom" } }), { status });

/**
 * The server behind the panel. `links` is what the list returns; null refuses it. `hold` delays the list until it
 * resolves. With `answers`, each list request waits there for its own answer instead.
 */
interface World {
  links: unknown[] | null; listError?: [code: string, status: number]; hold?: Promise<void>; answers?: ((links: unknown[]) => void)[];
  /** An unlink waits here before the server removes the link. */
  holdUnlink?: Promise<void>;
  /** The same, for the unlink of one link only, by uuid. */
  holdUnlinkOf?: Record<string, Promise<void>>;
  /** The provider list waits here. */
  holdProviders?: Promise<void>;
  /** The list is refused although there are links. */
  listFails?: boolean;
}
let world: World;
function serve(next: World) {
  world = next;
  authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = String(url);
    const method = init?.method ?? "GET";
    if (path === WAIVER_URL) return ok({});
    if (method === "DELETE" && path.startsWith("/api/design/links/")) {
      await world.holdUnlink;
      await world.holdUnlinkOf?.[path.split("/").pop()!];
      world.links = (world.links ?? []).filter((item) => (item as { uuid: string }).uuid !== path.split("/").pop());
      return ok({ uuid: path.split("/").pop() });
    }
    if (method === "POST" && path === "/api/design/links/create") {
      const created = link(`new-${(world.links ?? []).length + 1}`, { title: JSON.parse(String(init?.body)).title });
      world.links = [...(world.links ?? []), created];
      return ok({ link: created });
    }
    if (method === "POST" && path.endsWith("/session")) return ok({ editorUrl: null, embedUrl: null });
    if (path.endsWith("/preview")) return ok({ embedUrl: null });
    if (path.startsWith("/api/design/providers")) await world.holdProviders;
    if (path.startsWith("/api/design/providers")) return ok({ canConfigure: false, credentialStorage: true, providers: [provider] });
    if (path.startsWith("/api/design/links?")) {
      const { answers } = world;
      if (answers) return new Promise<Response>((resolve) => answers.push((links) => resolve(ok({ links }))));
      await world.hold;
      return world.links && !world.listFails ? ok({ links: world.links }) : fail(...(world.listError ?? ["FORBIDDEN", 403]));
    }
    throw new Error(`unexpected request ${method} ${path}`);
  });
  return userEvent.setup();
}

type Props = React.ComponentProps<typeof DesignsSection>;
const base: Props = { proposalUuid: PROPOSAL, initialOpen: false, count: 0, countReadAt: 1, canWrite: true, waiver: null, canWaive: false, canUndoWaiver: false };
const messages = { en, zh, ja, ko };
const page = (props: Partial<Props>, locale: keyof typeof messages = "en") => (
  <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
    <DesignsSection {...base} {...props} />
  </NextIntlClientProvider>
);
/** Renders the section, and returns `refreshed`: the page sent the section new props, as after router.refresh(). */
function mount(props: Partial<Props> = {}, locale: keyof typeof messages = "en") {
  const view = render(page(props, locale));
  return { refreshed: (next: Partial<Props>) => view.rerender(page({ ...props, ...next }, locale)) };
}

const section = () => screen.getByTestId("designs-section");
const header = () => within(section()).getAllByRole("button")[0];
const isOpen = () => header().getAttribute("aria-expanded") === "true";
const number = () => within(header()).queryByTestId("designs-count")?.textContent ?? null;
const content = () => section().querySelector<HTMLElement>("[data-slot=collapsible-content]");
/** Closed, the part below the header is an empty, hidden box: nothing inside it is rendered. */
const expectNothingBelowHeader = (root: Element = section()) => {
  const below = root.querySelector("[data-slot=collapsible-content]")!;
  expect(below).toHaveAttribute("hidden");
  expect(below).toBeEmptyDOMElement();
  expect(root.querySelectorAll("button")).toHaveLength(1);
};
const held = () => {
  const { promise: hold, resolve: release } = Promise.withResolvers<void>();
  return { hold, release };
};
const rows = () => within(section()).queryAllByTestId("design-link");
const listRequests = () => authFetch.mock.calls.filter(([url]) => String(url).startsWith("/api/design/links?")).length;
/** Requests that reach a design tool: a session or a preview of one design. */
const designToolRequests = () => authFetch.mock.calls.filter(([url]) => /\/(session|preview)$/.test(String(url))).length;
/** A browser keeps the content on screen while it animates out. jsdom has no animations, so this names them for the test. */
const closingAnimationPlays = () => {
  const computed = window.getComputedStyle.bind(window);
  const animating = vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = computed(element, pseudo);
    if (element.getAttribute("data-slot") !== "collapsible-content") return style;
    return new Proxy(style, {
      get(target, key) {
        if (key === "animationName") return element.getAttribute("data-state") === "open" ? "collapsible-down" : "collapsible-up";
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  });
  onTestFinished(() => animating.mockRestore());
};
const unlinkRow = async (user: ReturnType<typeof userEvent.setup>, index = 0) => {
  await user.click(within(rows()[index]).getByRole("button", { name: "Unlink" }));
  await user.click(within(rows()[index]).getByRole("button", { name: "Confirm unlink" }));
};
/** Long enough for a request the panel should not make to show up. */
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)); });
const OPENING = "data-[state=open]:animate-[collapsible-down_250ms_ease-in-out]";

beforeEach(() => {
  authFetch.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  refresh.mockReset();
});
afterEach(cleanup);

describe("DesignsSection", () => {
  describe("header", () => {
    it("is one real button with the icon, the title, the number and an arrow, and nothing else to click inside it", () => {
      serve({ links: [] });
      mount({ count: 2 });
      expect(header().tagName).toBe("BUTTON");
      expect(header()).toHaveAttribute("type", "button");
      expect(header()).toHaveTextContent(/^Designs2$/);
      expect(header().querySelectorAll("button, a, input, [role=button], [tabindex]")).toHaveLength(0);
      expect(header().querySelector(".lucide-palette")).toHaveAttribute("aria-hidden", "true");
      // Closed, the card is only its header.
      expectNothingBelowHeader();
    });

    it("tells screen readers whether it is open, and which part it opens", async () => {
      const user = serve({ links: [] });
      mount();
      expect(header()).toHaveAttribute("aria-expanded", "false");
      expect(header().querySelector(".lucide-chevron-down")).toBeInTheDocument();
      await user.click(header());
      expect(header()).toHaveAttribute("aria-expanded", "true");
      expect(header().querySelector(".lucide-chevron-up")).toBeInTheDocument();
      expect(header().querySelector(".lucide-chevron-down")).not.toBeInTheDocument();
      expect(content()).toHaveAttribute("id", header().getAttribute("aria-controls"));
    });

    it("opens and closes with a click, and with Tab then Enter or Space", async () => {
      const user = serve({ links: [] });
      mount();
      await user.click(header());
      expect(isOpen()).toBe(true);
      await user.click(header());
      expect(isOpen()).toBe(false);

      header().blur();
      await user.tab();
      expect(header()).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(isOpen()).toBe(true);
      await user.keyboard("{Enter}");
      expect(isOpen()).toBe(false);
      await user.keyboard(" ");
      expect(isOpen()).toBe(true);
      await user.keyboard(" ");
      expect(isOpen()).toBe(false);
      expect(header()).toHaveFocus();
    });

    it("shows 0 with nothing linked, and no number at all when the server could not give one", () => {
      serve({ links: [] });
      mount({ count: 0 });
      expect(number()).toBe("0");
      cleanup();
      mount({ count: null });
      expect(number()).toBeNull();
      expect(header()).toHaveTextContent(/^Designs$/);
    });

    it.each(Object.keys(messages) as (keyof typeof messages)[])("says \"No design needed\" while the proposal is waived, closed and open, with or without a number (%s)", async (locale) => {
      const user = serve({ links: [] });
      const text = messages[locale].designLinks;
      mount({ waiver, count: 0 }, locale);
      expect(header()).toHaveTextContent(`${text.title}0${text.waiver.title}`);
      await user.click(header());
      expect(within(header()).getByTestId("designs-waived")).toHaveTextContent(text.waiver.title);
      cleanup();

      mount({ waiver, count: null }, locale);
      expect(header()).toHaveTextContent(new RegExp(`^${text.title}${text.waiver.title}$`));
      cleanup();
      mount({ waiver: null, count: 3 }, locale);
      expect(within(header()).queryByTestId("designs-waived")).not.toBeInTheDocument();
    });
  });

  describe("first render", () => {
    it("renders on the server open with its number, and without the opening animation", () => {
      const html = renderToString(page({ initialOpen: true, count: 2 }));
      const server = document.createElement("div");
      server.innerHTML = html;
      const button = server.querySelector("button")!;
      expect(button).toHaveAttribute("aria-expanded", "true");
      expect(within(button).getByTestId("designs-count")).toHaveTextContent("2");
      const body = server.querySelector("[data-slot=collapsible-content]")!;
      expect(body).toHaveAttribute("data-state", "open");
      expect(body).not.toHaveAttribute("hidden");
      expect(body.className).toContain("data-[state=open]:animate-none");
      expect(body.className).not.toContain("collapsible-down");
      expect(body).toHaveTextContent(en.designLinks.loading);
    });

    it("renders on the server closed with its number, or with none, and with nothing below the header", () => {
      for (const [count, text] of [[0, "Designs0"], [4, "Designs4"], [null, "Designs"]] as const) {
        const server = document.createElement("div");
        server.innerHTML = renderToString(page({ initialOpen: false, count }));
        const button = server.querySelector("button")!;
        expect(button).toHaveAttribute("aria-expanded", "false");
        expect(button).toHaveTextContent(new RegExp(`^${text}$`));
        expectNothingBelowHeader(server);
      }
    });

    it("plays no opening animation when it starts open, and the usual ones once the person clicks", async () => {
      const user = serve({ links: [link("a")] });
      mount({ initialOpen: true, count: 1 });
      expect(content()!.className).toContain("data-[state=open]:animate-none");
      expect(content()!.className).not.toContain(OPENING);
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(content()!.className).not.toContain(OPENING);

      await user.click(header());
      await user.click(header());
      expect(content()!.className).toContain(OPENING);
      expect(content()!.className).not.toContain("animate-none");
    });

    it("plays the opening animation on the person's first click when it starts closed", async () => {
      const user = serve({ links: [] });
      mount();
      await user.click(header());
      expect(content()!.className).toContain(OPENING);
    });
  });

  describe("closed", () => {
    it("sends no request: no list, no providers, no preview and no design session", async () => {
      serve({ links: [link("a")] });
      mount({ count: 1 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(authFetch).not.toHaveBeenCalled();
      expectNothingBelowHeader();
      expect(section().querySelector("img, iframe")).toBeNull();
    });

    it("loads the list only once opened, and stops showing it once closed again", async () => {
      const user = serve({ links: [link("a"), link("b")] });
      mount({ count: 2 });
      await user.click(header());
      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(authFetch.mock.calls.some(([url]) => String(url).startsWith("/api/design/providers"))).toBe(true);
      // One preview per row, each as wide as the section's content.
      for (const row of rows()) {
        expect(row.querySelectorAll("img")).toHaveLength(1);
        expect(row.querySelector("img")!.parentElement).toHaveClass("aspect-video");
      }
      expect(rows()[0].parentElement!.className).not.toMatch(/grid-cols|flex-row/);

      const before = authFetch.mock.calls.length;
      await user.click(header());
      expectNothingBelowHeader();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(authFetch.mock.calls).toHaveLength(before);
    });
  });

  describe("the number", () => {
    it("is the server's until the list has loaded, then the list's", async () => {
      const { hold, release } = held();
      const user = serve({ links: [link("a")], hold });
      mount({ count: 5 });
      await user.click(header());
      expect(within(section()).getByRole("status")).toHaveTextContent(en.designLinks.loading);
      expect(number()).toBe("5");
      release();
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(number()).toBe("1");
    });

    it("follows linking and unlinking while open, and never opens or closes the section", async () => {
      const user = serve({ links: [link("a")] });
      const { refreshed } = mount({ initialOpen: true, count: 1 });
      await waitFor(() => expect(rows()).toHaveLength(1));

      await user.click(within(section()).getByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.type(dialog.getByLabelText("Or create a new file"), "Checkout mockups");
      await user.click(dialog.getByRole("button", { name: "Create new file" }));
      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(number()).toBe("2");
      expect(isOpen()).toBe(true);
      // The page reads its own number again after each change, and not for a list that only loaded.
      expect(refresh).toHaveBeenCalledTimes(1);

      for (const left of ["1", "0"]) {
        await user.click(within(rows()[0]).getByRole("button", { name: "Unlink" }));
        await user.click(within(rows()[0]).getByRole("button", { name: "Confirm unlink" }));
        await waitFor(() => expect(number()).toBe(left));
        expect(rows()).toHaveLength(Number(left));
        expect(isOpen()).toBe(true);
      }
      expect(within(section()).getByText(en.designLinks.empty)).toBeInTheDocument();
      expect(refresh).toHaveBeenCalledTimes(3);

      // The refresh the last unlink asked for arrives: a first visit would now start closed. This section stays open.
      const requests = listRequests();
      refreshed({ initialOpen: false, count: 0, countReadAt: 2 });
      expect(isOpen()).toBe(true);
      expect(number()).toBe("0");
      expect(within(section()).getByText(en.designLinks.empty)).toBeInTheDocument();
      expect(listRequests()).toBe(requests);
    });

    it("stays closed when the refresh after the person's own link arrives, though a first visit would now start open", async () => {
      const user = serve({ links: [] });
      const { refreshed } = mount({ initialOpen: false, count: 0, countReadAt: 1 });
      await user.click(header());
      await within(section()).findByText(en.designLinks.empty);
      await user.click(within(section()).getByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.type(dialog.getByLabelText("Or create a new file"), "Checkout mockups");
      await user.click(dialog.getByRole("button", { name: "Create new file" }));
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(refresh).toHaveBeenCalledTimes(1);
      await user.click(header());
      expect(isOpen()).toBe(false);

      refreshed({ initialOpen: true, count: 1, countReadAt: 2 });
      expect(isOpen()).toBe(false);
      expect(number()).toBe("1");
      expectNothingBelowHeader();
    });

    it("takes the page's newer number when the section is closed right after an unlink, before the list is back", async () => {
      const answers: ((links: unknown[]) => void)[] = [];
      const user = serve({ links: [link("a"), link("b")], answers });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(answers).toHaveLength(1));
      await act(async () => answers[0]([link("a"), link("b")]));
      await waitFor(() => expect(rows()).toHaveLength(2));

      await user.click(within(rows()[0]).getByRole("button", { name: "Unlink" }));
      await user.click(within(rows()[0]).getByRole("button", { name: "Confirm unlink" }));
      await waitFor(() => expect(answers).toHaveLength(2));
      expect(refresh).toHaveBeenCalledTimes(1);
      await user.click(header());
      expect(number()).toBe("2");

      refreshed({ count: 1, countReadAt: 2 });
      expect(number()).toBe("1");
      // The list the closed panel had asked for reports to nobody.
      await act(async () => answers[1]([link("b"), link("c"), link("d")]));
      expect(number()).toBe("1");
      expect(isOpen()).toBe(false);
    });

    it("takes the page's newer number on closing, when it had arrived before the list of the person's own change", async () => {
      const answers: ((links: unknown[]) => void)[] = [];
      const user = serve({ links: [link("a"), link("b")], answers });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(answers).toHaveLength(1));
      await act(async () => answers[0]([link("a"), link("b")]));
      await waitFor(() => expect(rows()).toHaveLength(2));

      await user.click(within(rows()[0]).getByRole("button", { name: "Unlink" }));
      await user.click(within(rows()[0]).getByRole("button", { name: "Confirm unlink" }));
      await waitFor(() => expect(answers).toHaveLength(2));
      // The page's reading comes back first. The open list still shows two rows, so the header keeps matching it.
      refreshed({ count: 1, countReadAt: 2 });
      expect(number()).toBe("2");
      expect(rows()).toHaveLength(2);

      await user.click(header());
      expect(number()).toBe("1");
      await act(async () => answers[1]([link("b")]));
      expect(number()).toBe("1");
    });

    it("keeps matching the list when the list of the person's own change comes back, and then keeps that number on closing", async () => {
      const answers: ((links: unknown[]) => void)[] = [];
      const user = serve({ links: [link("a"), link("b")], answers });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(answers).toHaveLength(1));
      await act(async () => answers[0]([link("a"), link("b")]));
      await waitFor(() => expect(rows()).toHaveLength(2));
      await user.click(within(rows()[0]).getByRole("button", { name: "Unlink" }));
      await user.click(within(rows()[0]).getByRole("button", { name: "Confirm unlink" }));
      await waitFor(() => expect(answers).toHaveLength(2));
      // Somebody else linked two more in the meantime: the list that comes back is the newest there is.
      refreshed({ count: 1, countReadAt: 2 });
      await act(async () => answers[1]([link("b"), link("c"), link("d")]));
      await waitFor(() => expect(rows()).toHaveLength(3));
      expect(number()).toBe("3");
      await user.click(header());
      expect(number()).toBe("3");
    });

    it("loads the list again when an unlink ends only after the section was closed and opened again", async () => {
      const { hold: holdUnlink, release: finishUnlink } = held();
      const user = serve({ links: [link("a"), link("b")], holdUnlink });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(2));
      await user.click(within(rows()[0]).getByRole("button", { name: "Unlink" }));
      await user.click(within(rows()[0]).getByRole("button", { name: "Confirm unlink" }));
      await user.click(header());
      await user.click(header());
      // The new opening's list is from before the unlink ended: it still has both.
      await waitFor(() => expect(listRequests()).toBe(2));
      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(refresh).not.toHaveBeenCalled();

      // The person has started something in the reopened panel.
      await user.click(within(section()).getByRole("button", { name: "Link design" }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.type(dialog.getByLabelText("Or create a new file"), "Checkout mockups");

      await act(async () => finishUnlink());
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(listRequests()).toBe(3);
      expect(refresh).toHaveBeenCalledTimes(1);
      // The same panel loaded again: what the person had open and typed is still there.
      expect(dialog.getByLabelText("Or create a new file")).toHaveValue("Checkout mockups");
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(number()).toBe("1");
      expect(isOpen()).toBe(true);
      refreshed({ initialOpen: true, count: 1, countReadAt: 2 });
      expect(number()).toBe("1");
      expect(rows()).toHaveLength(1);
    });

    it("loads the list again for each unlink of an earlier opening that ends, also with two of them", async () => {
      const first = held();
      const second = held();
      const user = serve({ links: [link("a"), link("b"), link("c")], holdUnlinkOf: { a: first.hold, b: second.hold } });
      mount({ initialOpen: true, count: 3, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(3));
      await unlinkRow(user, 0);
      await user.click(header());
      await user.click(header());
      await waitFor(() => expect(rows()).toHaveLength(3));
      await unlinkRow(user, 1);
      await user.click(header());
      await user.click(header());
      await waitFor(() => expect(rows()).toHaveLength(3));
      expect(listRequests()).toBe(3);

      await act(async () => first.release());
      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(number()).toBe("2");
      await act(async () => second.release());
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(number()).toBe("1");
      expect(listRequests()).toBe(5);
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(isOpen()).toBe(true);
    });

    it("keeps the rows and their number when that reload fails, and shows the page's number once closed", async () => {
      const { hold: holdUnlink, release: finishUnlink } = held();
      const user = serve({ links: [link("a"), link("b")], holdUnlink });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(2));
      await unlinkRow(user);
      await user.click(header());
      await user.click(header());
      await waitFor(() => expect(rows()).toHaveLength(2));

      world.listFails = true;
      await act(async () => finishUnlink());
      expect(await within(section()).findByRole("alert")).toBeInTheDocument();
      expect(listRequests()).toBe(3);
      refreshed({ initialOpen: true, count: 1, countReadAt: 2 });
      // The two old rows are still on screen, so the header still counts them.
      expect(rows()).toHaveLength(2);
      expect(number()).toBe("2");
      expect(isOpen()).toBe(true);

      await user.click(header());
      expect(number()).toBe("1");
    });

    it("asks no panel for its list when the unlink ends while the section is closed: the next opening loads it", async () => {
      const { hold: holdUnlink, release: finishUnlink } = held();
      const user = serve({ links: [link("a"), link("b")], holdUnlink });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(2));
      await user.click(within(rows()[0]).getByRole("button", { name: "Unlink" }));
      await user.click(within(rows()[0]).getByRole("button", { name: "Confirm unlink" }));
      await user.click(header());
      await act(async () => finishUnlink());
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(listRequests()).toBe(1);
      refreshed({ initialOpen: true, count: 1, countReadAt: 2 });
      expect(number()).toBe("1");

      await user.click(header());
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(listRequests()).toBe(2);
      expect(number()).toBe("1");
    });

    it("keeps the panel on screen when the change is its own: the list reloads once, in place", async () => {
      const user = serve({ links: [link("a"), link("b")] });
      mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(2));
      const kept = rows()[1];
      await user.click(within(rows()[0]).getByRole("button", { name: "Unlink" }));
      await user.click(within(rows()[0]).getByRole("button", { name: "Confirm unlink" }));
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(rows()[0]).toBe(kept);
      expect(listRequests()).toBe(2);
    });

    it("ignores a list that arrives after closing, also when a refresh brought a newer number first", async () => {
      const answers: ((links: unknown[]) => void)[] = [];
      const user = serve({ links: [], answers });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(answers).toHaveLength(1));
      await user.click(header());
      expect(number()).toBe("2");

      refreshed({ count: 3, countReadAt: 2 });
      expect(number()).toBe("3");
      await act(async () => answers[0]([link("a"), link("b")]));
      expect(number()).toBe("3");
      expect(refresh).not.toHaveBeenCalled();
    });

    it("ignores the list of an earlier opening, once the section was closed and opened again", async () => {
      const answers: ((links: unknown[]) => void)[] = [];
      const user = serve({ links: [], answers });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(answers).toHaveLength(1));
      await user.click(header());
      await user.click(header());
      await waitFor(() => expect(answers).toHaveLength(2));

      await act(async () => answers[1]([link("a"), link("b"), link("c")]));
      await waitFor(() => expect(rows()).toHaveLength(3));
      expect(number()).toBe("3");
      await act(async () => answers[0]([link("a"), link("b")]));
      expect(rows()).toHaveLength(3);
      expect(number()).toBe("3");

      // The open list is this opening's, so it still wins over a refresh.
      refreshed({ count: 9, countReadAt: 2 });
      expect(number()).toBe("3");
    });

    it("ignores a list that arrives while the closing animation still shows the panel, and loads a new list when reopened then", async () => {
      closingAnimationPlays();
      const answers: ((links: unknown[]) => void)[] = [];
      const user = serve({ links: [], answers });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(answers).toHaveLength(1));

      await user.click(header());
      expect(isOpen()).toBe(false);
      expect(within(section()).getByRole("status")).toHaveTextContent(en.designLinks.loading);
      refreshed({ count: 3, countReadAt: 2 });
      await act(async () => answers[0]([link("a"), link("b")]));
      await settle();
      expect(number()).toBe("3");
      // The late list draws no rows, so no row asks a design tool for its preview.
      expect(rows()).toHaveLength(0);
      expect(designToolRequests()).toBe(0);

      // Reopened before the animation ended: the panel is drawn anew, so the list on screen is this opening's.
      await user.click(header());
      await waitFor(() => expect(answers).toHaveLength(2));
      await act(async () => answers[1]([link("a")]));
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(number()).toBe("1");
      refreshed({ count: 7, countReadAt: 3 });
      expect(number()).toBe("1");
    });

    it("starts no design session when the provider list arrives while the closing animation still shows the rows", async () => {
      closingAnimationPlays();
      const { hold: holdProviders, release: sendProviders } = held();
      const user = serve({ links: [link("a"), link("b")], holdProviders });
      mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(designToolRequests()).toBe(0);

      await user.click(header());
      expect(isOpen()).toBe(false);
      expect(rows()).toHaveLength(2);
      await act(async () => sendProviders());
      await settle();
      expect(designToolRequests()).toBe(0);
    });

    it("asks for no list when the person's unlink ends while the closing animation still shows its panel", async () => {
      closingAnimationPlays();
      const { hold: holdUnlink, release: finishUnlink } = held();
      const user = serve({ links: [link("a"), link("b")], holdUnlink });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(2));
      await unlinkRow(user);
      await user.click(header());
      expect(rows()).toHaveLength(2);

      await act(async () => finishUnlink());
      await settle();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(listRequests()).toBe(1);
      refreshed({ initialOpen: true, count: 1, countReadAt: 2 });
      expect(number()).toBe("1");
      expect(isOpen()).toBe(false);

      await user.click(header());
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(listRequests()).toBe(2);
      expect(number()).toBe("1");
    });

    it("asks for no list when an earlier opening's unlink ends while the closing animation shows a later panel", async () => {
      closingAnimationPlays();
      const { hold: holdUnlink, release: finishUnlink } = held();
      const user = serve({ links: [link("a"), link("b")], holdUnlink });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(2));
      await unlinkRow(user);
      await user.click(header());
      await user.click(header());
      await waitFor(() => expect(listRequests()).toBe(2));
      await waitFor(() => expect(rows()).toHaveLength(2));
      await user.click(header());
      expect(rows()).toHaveLength(2);

      await act(async () => finishUnlink());
      await settle();
      expect(listRequests()).toBe(2);
      refreshed({ initialOpen: true, count: 1, countReadAt: 2 });
      expect(number()).toBe("1");
    });

    it("keeps the list's number after closing, until a refresh brings a newer one", async () => {
      const user = serve({ links: [link("a"), link("b"), link("c")] });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      await waitFor(() => expect(number()).toBe("3"));
      await user.click(header());
      expect(isOpen()).toBe(false);
      expect(number()).toBe("3");

      // A render that brings no newer reading changes nothing.
      refreshed({ count: 2, countReadAt: 1 });
      expect(number()).toBe("3");
      // A newer reading with the number the page already had still counts as newer.
      refreshed({ count: 2, countReadAt: 2 });
      expect(number()).toBe("2");
      refreshed({ count: 4, countReadAt: 3 });
      expect(number()).toBe("4");
      expect(isOpen()).toBe(false);
    });

    it("matches the list while open, whatever a refresh brings", async () => {
      const user = serve({ links: [link("a")] });
      const { refreshed } = mount({ initialOpen: true, count: 1, countReadAt: 1 });
      await waitFor(() => expect(rows()).toHaveLength(1));
      refreshed({ count: 7, countReadAt: 2 });
      expect(number()).toBe("1");
      refreshed({ count: null, countReadAt: 3 });
      expect(number()).toBe("1");
      expect(rows()).toHaveLength(1);

      // Closed, it still shows the list's number; the next refresh replaces it.
      await user.click(header());
      expect(number()).toBe("1");
      refreshed({ count: 7, countReadAt: 4 });
      expect(number()).toBe("7");

      // Opened again, the server's number shows until the list is back.
      const { hold, release } = held();
      world.links = [link("a"), link("b")];
      world.hold = hold;
      await user.click(header());
      expect(number()).toBe("7");
      release();
      await waitFor(() => expect(number()).toBe("2"));
    });

    it("stays the server's while the open list could not load, and takes a newer reading", async () => {
      serve({ links: null, listError: ["INTERNAL_ERROR", 500] });
      const { refreshed } = mount({ initialOpen: true, count: 2, countReadAt: 1 });
      expect(await within(section()).findByRole("alert")).toBeInTheDocument();
      expect(number()).toBe("2");
      refreshed({ count: 3, countReadAt: 2 });
      expect(number()).toBe("3");
    });

    it("stays hidden for a viewer who may not read designs, also after they open the section", async () => {
      const user = serve({ links: null });
      mount({ count: null, canWrite: false });
      await user.click(header());
      expect(await within(section()).findByRole("alert")).toHaveTextContent(en.designLinks.errors.forbidden);
      expect(number()).toBeNull();
      expect(isOpen()).toBe(true);
    });

    it("appears once the list loads, when only the server's reading had failed", async () => {
      const user = serve({ links: [link("a")] });
      mount({ count: null });
      await user.click(header());
      await waitFor(() => expect(number()).toBe("1"));
    });
  });

  describe("only the person opens or closes it", () => {
    // What the page would send after each change: the state for a first visit, the new number and the waiver.
    const laterPages: [what: string, props: Partial<Props>][] = [
      ["a page refresh", { countReadAt: 2 }],
      ["a design linked by someone else", { initialOpen: true, count: 3, countReadAt: 2 }],
      ["the last design unlinked by someone else", { initialOpen: false, count: 0, countReadAt: 2 }],
      ["a status change to pending", { initialOpen: true, countReadAt: 2, canWaive: false, canUndoWaiver: false }],
      ["a status change to approved or closed", { initialOpen: false, countReadAt: 2, canWrite: false }],
      ["\"No design needed\" chosen", { initialOpen: false, waiver, canUndoWaiver: true, countReadAt: 2 }],
      ["a number that can no longer be read", { initialOpen: false, count: null, countReadAt: 2 }],
    ];

    it.each(laterPages)("stays closed after %s", async (_what, props) => {
      serve({ links: [link("a")] });
      const { refreshed } = mount({ initialOpen: false, count: 1, canWaive: true });
      refreshed(props);
      refreshed({ ...props, countReadAt: 3 });
      expect(isOpen()).toBe(false);
      expectNothingBelowHeader();
      expect(authFetch).not.toHaveBeenCalled();
    });

    it.each(laterPages)("stays open after %s, without loading the list again", async (_what, props) => {
      serve({ links: [link("a")] });
      const { refreshed } = mount({ initialOpen: true, count: 1, canWaive: true });
      await waitFor(() => expect(rows()).toHaveLength(1));
      refreshed(props);
      refreshed({ ...props, countReadAt: 3 });
      expect(isOpen()).toBe(true);
      expect(rows()).toHaveLength(1);
      expect(listRequests()).toBe(1);
      // No opening animation either: the section was never closed.
      expect(content()!.className).not.toContain(OPENING);
    });

    it("stays as the person left it: closed by them, then a refresh that would start open", async () => {
      const user = serve({ links: [link("a")] });
      const { refreshed } = mount({ initialOpen: true, count: 1 });
      await waitFor(() => expect(rows()).toHaveLength(1));
      await user.click(header());
      refreshed({ initialOpen: true, count: 2, countReadAt: 2 });
      expect(isOpen()).toBe(false);
      expect(number()).toBe("2");
    });
  });

  describe("what the section holds", () => {
    it("shows the notice first, then the designs, to a reader: no Undo and no buttons", async () => {
      const user = serve({ links: [link("a")] });
      mount({ waiver, count: 1, canWrite: false });
      await user.click(header());
      await waitFor(() => expect(rows()).toHaveLength(1));
      const body = content()!.firstElementChild!;
      expect(body.firstElementChild).toHaveAttribute("data-testid", "design-waiver-notice");
      expect(within(section()).getByText(waiver.reason)).toBeInTheDocument();
      expect(within(section()).getAllByRole("button")).toHaveLength(1);
    });

    it("keeps Undo working, and stays open while the page refreshes without the waiver", async () => {
      const user = serve({ links: [] });
      const { refreshed } = mount({ waiver, canUndoWaiver: true });
      await user.click(header());
      await user.click(within(section()).getByRole("button", { name: en.designLinks.waiver.undo }));
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      expect(authFetch.mock.calls.some(([url, init]) => url === WAIVER_URL && init?.method === "DELETE")).toBe(true);

      refreshed({ waiver: null, canUndoWaiver: false, canWaive: true, initialOpen: true, countReadAt: 2 });
      expect(isOpen()).toBe(true);
      expect(within(header()).queryByTestId("designs-waived")).not.toBeInTheDocument();
      expect(within(section()).queryByTestId("design-waiver-notice")).not.toBeInTheDocument();
      expect(within(section()).getByRole("button", { name: en.designLinks.waiver.title })).toBeInTheDocument();
    });

    it("keeps the \"No design needed\" button working below the list, and stays open once the proposal is waived", async () => {
      const user = serve({ links: [] });
      const { refreshed } = mount({ initialOpen: true, canWaive: true });
      await within(section()).findByText(en.designLinks.empty);
      const buttons = within(section()).getAllByRole("button").map((button) => button.textContent);
      expect(buttons).toEqual(["Designs0", "Link design", en.designLinks.waiver.title]);

      await user.click(within(section()).getByRole("button", { name: en.designLinks.waiver.title }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.type(dialog.getByRole("textbox", { name: en.designLinks.waiver.reason }), "Copy change only.");
      await user.click(dialog.getByRole("button", { name: en.designLinks.waiver.confirm }));
      await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
      expect(authFetch.mock.calls.some(([url, init]) => url === WAIVER_URL && init?.method === "POST")).toBe(true);

      // A first visit to a waived proposal with nothing linked would start closed. This one stays open.
      refreshed({ waiver, canWaive: false, canUndoWaiver: true, initialOpen: false, countReadAt: 2 });
      expect(isOpen()).toBe(true);
      expect(within(header()).getByTestId("designs-waived")).toBeInTheDocument();
      expect(within(section()).getByTestId("design-waiver-notice")).toBeInTheDocument();
    });
  });
});
