// @vitest-environment jsdom
// The agent details of an agent that its token limit keeps in the arcade. The texts are the real ones, in every
// language, so a missing or misspelt key fails here.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enFile from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

const en = withProductName(enFile);

const fetchAction = vi.hoisted(() => vi.fn());
const pref = vi.hoisted(() => ({ flat2d: false }));
const shown = vi.hoisted(() => ({ open: true }));
const canvas = vi.hoisted(() => ({
  last: null as null | { agents: { key: string; zone: string }[]; onAgentsSelect: (keys: string[]) => void },
}));
vi.mock("@/app/(dashboard)/workspace-actions", () => ({
  getWorkspaceAgentsAction: fetchAction,
  getWorkspaceScopeOptionsAction: async () => ({ success: false }),
}));
vi.mock("@/contexts/dashboard-event-context", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/contexts/dashboard-event-context")>(),
  useDashboardEventsOptional: () => null,
}));
vi.mock("@/contexts/pixel-activity-context", () => ({ usePixelActivity: () => ({ open: shown.open, setOpen: vi.fn() }) }));
vi.mock("@/contexts/pixel-view-preference-context", () => ({
  usePixelViewPreference: () => ({ flat2d: pref.flat2d, loaded: true, loadFailed: false, saving: false, setFlat2d: vi.fn() }),
}));
vi.mock("@/components/ui/select", () => {
  type Kids = { children?: React.ReactNode };
  const Pass = ({ children }: Kids) => <div>{children}</div>;
  return { Select: Pass, SelectTrigger: Pass, SelectValue: () => null, SelectContent: Pass, SelectGroup: Pass, SelectLabel: Pass, SelectItem: () => null };
});
vi.mock("@/components/ui/dialog", () => {
  const Pass = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  return { Dialog: Pass, DialogContent: Pass, DialogTitle: Pass, DialogDescription: Pass };
});
vi.mock("@/components/iso/scene-canvas", () => ({
  SceneCanvas: (props: NonNullable<typeof canvas.last>) => {
    canvas.last = props;
    return null;
  },
}));

import { PixelCanvasWidget } from "@/components/pixel-canvas-widget";

const MESSAGES = { en, ja, ko, zh };
type Locale = keyof typeof MESSAGES;
const H = 60 * 60 * 1000;
const D = 24 * H;
const start = new Date("2026-12-30T12:00:00.000Z");
const inMs = (ms: number) => new Date(start.getTime() + ms).toISOString();
const receipt = { type: "task", uuid: "t1", title: "Send a receipt email after checkout", projectUuid: "p1" };
const stock = { type: "task", uuid: "t2", title: "Show stock levels on the product page", projectUuid: "p1" };
const limited = (key: string, name: string, state: "out" | "near", resetsAt: string, relatedEntity?: typeof receipt) => ({
  key, name, activity: "idle", source: "lifecycle", limit: { state, resetsAt }, ...(relatedEntity ? { relatedEntity } : {}),
});
const ember = limited("ember", "Ember", "out", inMs(2 * H), receipt);
const onyx = limited("onyx", "Onyx", "near", inMs(3 * D), stock);
const list = (...data: unknown[]) => ({ success: true, data });

const tree = (locale: Locale) => (
  <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone="UTC" onError={(error) => { throw error; }}>
    <PixelCanvasWidget defaultScope={{ kind: "all" }} />
  </NextIntlClientProvider>
);
async function mount(locale: Locale = "en") {
  const view = render(tree(locale));
  await act(() => vi.advanceTimersByTimeAsync(0));
  return view;
}
// The dialog closes or opens; the widget itself stays on the page.
async function setOpen(view: Awaited<ReturnType<typeof mount>>, open: boolean) {
  shown.open = open;
  view.rerender(tree("en"));
  await act(() => vi.advanceTimersByTimeAsync(0));
}
const select = (...keys: string[]) => act(() => canvas.last!.onAgentsSelect(keys));
const card = (name: string) => {
  const found = screen.getAllByRole("region").find((region) => within(region).queryByRole("heading", { name }));
  if (!found) throw new Error(`no details of ${name}`);
  return found;
};
// The card's lines, in order: name, badge and source; the state line; the work line.
const lines = (name: string) => [...card(name).children].map((line) => [...line.childNodes].map((node) => node.textContent).filter(Boolean));
const passed = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
  fetchAction.mockReset().mockResolvedValue(list(ember, onyx));
  pref.flat2d = false;
  shown.open = true;
  canvas.last = null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("agent details of a token limit", () => {
  it("shows an agent that is out of tokens: the state, when it can work again and the work it keeps", async () => {
    await mount();
    expect(canvas.last!.agents.map((agent) => agent.zone)).toEqual(["arcade", "arcade"]);
    select("ember");
    expect(lines("Ember")).toEqual([
      ["Ember", "Out of tokens", `Derived from ${PRODUCT_NAME}`],
      ["Can work again in 2 hours"],
      ["Current work", "Send a receipt email after checkout"],
    ]);
    expect(within(card("Ember")).getByRole("link", { name: receipt.title }).getAttribute("href")).toBe("/projects/p1/tasks/t1");
  });

  it("shows an agent near its token limit: the state, when the limit resets and the work it keeps", async () => {
    await mount();
    select("onyx");
    expect(lines("Onyx")).toEqual([
      ["Onyx", "Near its token limit", `Derived from ${PRODUCT_NAME}`],
      ["Limit resets in 3 days"],
      ["Current work", "Show stock levels on the product page"],
    ]);
    expect(within(card("Onyx")).getByRole("link", { name: stock.title }).getAttribute("href")).toBe("/projects/p1/tasks/t2");
  });

  it("links an idea or a proposal that the agent keeps", async () => {
    const idea = { type: "idea", uuid: "i1", title: "Gift cards", projectUuid: "p2" };
    fetchAction.mockResolvedValue(list({ ...ember, relatedEntity: idea }));
    await mount();
    select("ember");
    expect(within(card("Ember")).getByRole("link", { name: "Gift cards" }).getAttribute("href")).toBe("/projects/p2/dashboard?panel=i1");
  });

  it("shows the state and the time of an agent without work, and no work line", async () => {
    fetchAction.mockResolvedValue(list(limited("ember", "Ember", "out", inMs(2 * H)), limited("onyx", "Onyx", "near", inMs(3 * D))));
    await mount();
    select("ember", "onyx");
    expect(lines("Ember")).toEqual([["Ember", "Out of tokens", `Derived from ${PRODUCT_NAME}`], ["Can work again in 2 hours"]]);
    expect(lines("Onyx")).toEqual([["Onyx", "Near its token limit", `Derived from ${PRODUCT_NAME}`], ["Limit resets in 3 days"]]);
  });

  it("shows agents without a limit as before", async () => {
    fetchAction.mockResolvedValue(list(
      { key: "idle", name: "Hazel", activity: "idle", source: "lifecycle" },
      { key: "busy", name: "Quill", activity: "working", source: "lifecycle", entity: receipt },
      { key: "wait", name: "Nova", activity: "waiting", source: "lifecycle", wait: { on: "human", kind: "review", entity: stock } },
    ));
    await mount();
    expect(canvas.last!.agents.map((agent) => agent.zone)).toEqual(["arcade", "workstation", "waiting"]);
    select("idle", "busy", "wait");
    expect(lines("Hazel")).toEqual([["Hazel", "Idle", `Derived from ${PRODUCT_NAME}`], ["No active assignment in this scope"]]);
    expect(lines("Quill")).toEqual([
      ["Quill", "Working", `Derived from ${PRODUCT_NAME}`], ["Work is in progress"], ["Send a receipt email after checkout"],
    ]);
    expect(lines("Nova")).toEqual([
      ["Nova", "Waiting", `Derived from ${PRODUCT_NAME}`], ["Waiting for task review"], ["Show stock levels on the product page"],
    ]);
  });

  it.each([
    ["en", "Out of tokens", "Can work again in 2 hours", "Near its token limit", "Limit resets in 3 days", "Current work"],
    ["zh", "令牌已用完", "2小时后可继续工作", "接近令牌限额", "限额3天后重置", "当前工作"],
    ["ja", "トークン切れ", "作業再開：2 時間後", "トークン上限間近", "上限リセット：3 日後", "現在の作業"],
    ["ko", "토큰 소진", "2시간 후 작업 재개 가능", "토큰 한도 임박", "한도 3일 후 초기화", "현재 작업"],
  ] as const)("writes both states in %s", async (locale, out, outTime, near, nearTime, work) => {
    await mount(locale);
    select("ember", "onyx");
    const source = MESSAGES[locale].pixelCanvas.source.lifecycle;
    expect(lines("Ember")).toEqual([["Ember", out, source], [outTime], [work, receipt.title]]);
    expect(lines("Onyx")).toEqual([["Onyx", near, source], [nearTime], [work, stock.title]]);
  });

  it("has the same limit texts in every language, each with its time", () => {
    for (const messages of Object.values(MESSAGES)) {
      const { limit } = messages.pixelCanvas;
      expect(Object.keys(limit)).toEqual(["out", "near", "outUntil", "nearUntil"]);
      expect(limit.outUntil).toContain("{time}");
      expect(limit.nearUntil).toContain("{time}");
    }
  });

  it("shows the same details in the flat 2D view, with the agents in the arcade", async () => {
    pref.flat2d = true;
    await mount();
    const arcade = screen.getByRole("group", { name: "ARCADE" });
    await act(() => within(arcade).getByRole("button", { name: "Ember" }).click());
    expect(within(arcade).getByRole("button", { name: "Onyx" })).toBeTruthy();
    expect(lines("Ember")).toEqual([
      ["Ember", "Out of tokens", `Derived from ${PRODUCT_NAME}`],
      ["Can work again in 2 hours"],
      ["Current work", "Send a receipt email after checkout"],
    ]);
  });
});

describe("a limit time that passes while the view is open", () => {
  const soon = limited("ember", "Ember", "out", inMs(20_000), receipt);
  const stateLine = (name: string) => lines(name)[1][0];

  it("refreshes the view once at that time, and the agent goes back to its place", async () => {
    fetchAction
      .mockResolvedValueOnce(list(soon))
      .mockResolvedValue(list({ key: "ember", name: "Ember", activity: "working", source: "lifecycle", entity: receipt }));
    await mount();
    select("ember");
    expect(stateLine("Ember")).toBe("Can work again in 20 seconds");
    await passed(19_999);
    expect(fetchAction).toHaveBeenCalledTimes(1);
    await passed(1);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    expect(canvas.last!.agents.map((agent) => agent.zone)).toEqual(["workstation"]);
    expect(lines("Ember")).toEqual([["Ember", "Working", `Derived from ${PRODUCT_NAME}`], ["Work is in progress"], [receipt.title]]);
    // Nothing is left to wait for but the usual recheck.
    await passed(9_999);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    await passed(1);
    expect(fetchAction).toHaveBeenCalledTimes(3);
  });

  it("asks once when the server still gives the same time, and says now instead of a time in the past", async () => {
    // A browser clock ahead of the server's: every answer still holds the limit that has passed here.
    fetchAction.mockResolvedValue(list(soon));
    await mount();
    select("ember");
    await passed(20_000);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    expect(stateLine("Ember")).toBe("Can work again now");
    await passed(9_999);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    expect(stateLine("Ember")).toBe("Can work again now");
    // Only the rechecks every 30 seconds follow, and none of them shows a time in the past.
    for (let rechecks = 3; rechecks <= 6; rechecks++) {
      await passed(rechecks === 3 ? 1 : 30_000);
      expect(fetchAction).toHaveBeenCalledTimes(rechecks);
      expect(stateLine("Ember")).toBe("Can work again now");
      expect(card("Ember").textContent).not.toMatch(/ago/);
    }
  });

  it("says now when the refresh at that time fails, and until a list arrives", async () => {
    let answer: (value: unknown) => void = () => {};
    fetchAction
      .mockResolvedValueOnce(list(limited("onyx", "Onyx", "near", inMs(20_000), stock)))
      .mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await mount();
    select("onyx");
    expect(stateLine("Onyx")).toBe("Limit resets in 20 seconds");
    await passed(20_000);
    expect(screen.getByRole("status").textContent).toBe("Could not refresh workspace activity.");
    expect(stateLine("Onyx")).toBe("Limit resets now");
    // The next recheck is on its way, with no answer yet.
    await passed(15_000);
    expect(fetchAction).toHaveBeenCalledTimes(3);
    expect(stateLine("Onyx")).toBe("Limit resets now");
    await act(async () => answer(list({ key: "onyx", name: "Onyx", activity: "working", source: "lifecycle", entity: stock })));
    expect(lines("Onyx")[0]).toEqual(["Onyx", "Working", `Derived from ${PRODUCT_NAME}`]);
  });

  it("shows a limit that had already passed when the list arrived as now, and asks once", async () => {
    fetchAction.mockResolvedValue(list(limited("ember", "Ember", "out", inMs(-5 * 60_000), receipt)));
    await mount();
    select("ember");
    await passed(0);
    expect(stateLine("Ember")).toBe("Can work again now");
    expect(fetchAction).toHaveBeenCalledTimes(2);
    await passed(29_999);
    expect(fetchAction).toHaveBeenCalledTimes(2);
  });

  it("says now from the moment the time passes, before the refresh at that time is answered", async () => {
    fetchAction.mockResolvedValueOnce(list(soon)).mockReturnValueOnce(new Promise(() => {}));
    await mount();
    select("ember");
    await passed(20_000);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    expect(stateLine("Ember")).toBe("Can work again now");
  });

  it("asks once for several times that have all passed", async () => {
    // A browser clock far ahead of the server's: every limit in the list lies behind it.
    fetchAction.mockResolvedValue(list(
      limited("ember", "Ember", "out", inMs(-5 * 60_000), receipt),
      limited("onyx", "Onyx", "near", inMs(-60_000), stock),
      limited("quill", "Quill", "near", inMs(-1000)),
    ));
    await mount();
    await passed(10);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    select("ember", "onyx");
    expect(stateLine("Ember")).toBe("Can work again now");
    expect(stateLine("Onyx")).toBe("Limit resets now");
    await passed(29_989);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    await passed(1);
    expect(fetchAction).toHaveBeenCalledTimes(3);
  });

  it("serves a time that joined the list while it waited, when the timer fires late", async () => {
    const first = limited("ember", "Ember", "out", inMs(40_000), receipt);
    const second = limited("onyx", "Onyx", "near", inMs(41_000), stock);
    fetchAction.mockResolvedValueOnce(list(first)).mockResolvedValue(list(first, second));
    await mount();
    await passed(30_000); // the recheck brings the second limit; the earliest time, and so the timer, stay
    expect(fetchAction).toHaveBeenCalledTimes(2);
    // A tab in the background: the clock moves on, the timers are late.
    vi.setSystemTime(start.getTime() + 45_000);
    await passed(10_000);
    expect(fetchAction).toHaveBeenCalledTimes(3);
    await passed(5_000);
    expect(fetchAction).toHaveBeenCalledTimes(3);
  });

  it("refreshes at each of several times, the earliest first", async () => {
    const later = limited("onyx", "Onyx", "near", inMs(50_000), stock);
    fetchAction.mockResolvedValue(list(later, soon));
    await mount();
    select("ember", "onyx");
    await passed(20_000);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    expect(stateLine("Ember")).toBe("Can work again now");
    expect(stateLine("Onyx")).toBe("Limit resets in 30 seconds");
    await passed(10_000); // the recheck after 30 seconds
    expect(fetchAction).toHaveBeenCalledTimes(3);
    await passed(19_999);
    expect(fetchAction).toHaveBeenCalledTimes(3);
    await passed(1);
    expect(fetchAction).toHaveBeenCalledTimes(4);
    expect(stateLine("Onyx")).toBe("Limit resets now");
  });

  it("keeps the time up to date with each recheck, also with one that fails", async () => {
    fetchAction.mockResolvedValue(list(limited("ember", "Ember", "out", inMs(H + 20 * 60_000), receipt)));
    await mount();
    select("ember");
    expect(stateLine("Ember")).toBe("Can work again in 1 hour");
    await passed(30 * 60_000);
    expect(stateLine("Ember")).toBe("Can work again in 50 minutes");
    fetchAction.mockRejectedValue(new Error("offline"));
    await passed(30 * 60_000);
    expect(screen.getByRole("status").textContent).toBe("Could not refresh workspace activity.");
    expect(stateLine("Ember")).toBe("Can work again in 20 minutes");
  });

  it("sets no timer for a time further away than a browser timer can wait", async () => {
    fetchAction.mockResolvedValue(list(limited("ember", "Ember", "out", inMs(40 * D), receipt)));
    await mount();
    await passed(29_999);
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });

  it("does not ask again for a time it has handled after the view was closed and opened again", async () => {
    fetchAction.mockResolvedValue(list(soon));
    const view = await mount();
    await passed(20_000);
    expect(fetchAction).toHaveBeenCalledTimes(2);
    await setOpen(view, false);
    await setOpen(view, true);
    // The opening asks once, as always. The passed time, which the server still gives, starts no second request.
    expect(fetchAction).toHaveBeenCalledTimes(3);
    select("ember");
    expect(stateLine("Ember")).toBe("Can work again now");
    await passed(29_999);
    expect(fetchAction).toHaveBeenCalledTimes(3);
    await passed(1);
    expect(fetchAction).toHaveBeenCalledTimes(4);
  });

  it("stops waiting when the dialog closes", async () => {
    fetchAction.mockResolvedValue(list(soon));
    const view = await mount();
    await setOpen(view, false);
    await passed(60_000);
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the widget leaves the page", async () => {
    fetchAction.mockResolvedValue(list(soon));
    const view = await mount();
    view.unmount();
    await passed(60_000);
    expect(fetchAction).toHaveBeenCalledTimes(1);
  });
});
