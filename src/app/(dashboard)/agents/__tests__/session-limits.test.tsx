// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../../../generated/prisma/client";
import en from "../../../../../messages/en.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import zh from "../../../../../messages/zh.json";
import AgentPage from "../[uuid]/page";
import { SessionLimits } from "../[uuid]/session-limits";
import { sessionLimits } from "../[uuid]/actions";

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const state = vi.hoisted(() => ({ db: null as unknown, auth: {} }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: () => state.auth }));
vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

afterEach(cleanup);
const messages = { en, ja, ko, zh };
const builtin = {
  unit: "percent", source: "builtin", fiveHourSlowPercent: 70, fiveHourStopPercent: 90,
  weeklySlowPercent: 70, weeklyStopPercent: 90,
} as const;

function mount(
  { effective = builtin, company = null }: Partial<ComponentProps<typeof SessionLimits>["initial"]> = {},
  locale: keyof typeof messages = "en",
) {
  render(<NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
    <SessionLimits uuid="test" initial={{ name: "Test", effective, company }} />
  </NextIntlClientProvider>);
}

it("offers only the company default to someone who may not change the agent's limits", async () => {
  mount({ effective: null, company: builtin });
  expect(screen.getAllByRole("spinbutton")).toHaveLength(4);
  expect(screen.getAllByText("Save")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Weekly slow (%)"), { target: { value: "0" } });
  fireEvent.click(screen.getByText("Save"));
  expect(screen.getByRole("status")).toHaveTextContent("Enter whole percentages");
});

it.each([
  ["en", "An agent at Stop gets no task hand-offs and is not picked for reviews."],
  ["ja", "「停止」のエージェントは課題を引き継げず、レビュー担当にも選ばれません。"],
  ["ko", "“중지” 상태의 에이전트는 작업을 인계받을 수 없으며 검토 담당으로도 선택되지 않습니다."],
  ["zh", "处于“停止”状态的智能体不能接收移交的任务，也不会被选为审查者。"],
] as const)("says in %s what the limits do", (locale, text) => {
  mount({}, locale);
  expect(screen.getByText(text, { exact: false })).toBeInTheDocument();
});

it.each(["", "0", "1.5", "90", "101"])("rejects slow value %s before submitting", value => {
  mount();
  fireEvent.change(screen.getByLabelText("Weekly slow (%)"), { target: { value } });
  fireEvent.click(screen.getByText("Save"));
  expect(screen.getByRole("status")).toHaveTextContent("Enter whole percentages");
});

const connectionString = process.env.RESEARCH_DATABASE_URL;
it.skipIf(!connectionString)("saves defaults and owner overrides through the page and restores inheritance", async () => {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  state.db = db;
  const { uuid: companyUuid } = await db.company.create({ data: { name: "limits UI" } });
  const ownerUuid = crypto.randomUUID();
  const listedUuid = crypto.randomUUID();
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", listedUuid);
  const user = { type: "user", companyUuid, actorUuid: crypto.randomUUID() };
  try {
    const { uuid } = await db.agent.create({ data: { companyUuid, name: "Agent", ownerUuid } });
    async function openPage() {
      cleanup();
      render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        {await AgentPage({ params: Promise.resolve({ uuid }) })}
      </NextIntlClientProvider>);
    }
    state.auth = { ...user, workspaceAdmin: true };
    await openPage();
    fireEvent.change(screen.getAllByLabelText("Weekly slow (%)")[1], { target: { value: "50" } });
    fireEvent.click(screen.getAllByText("Save")[1]);
    await screen.findByText("Using company default");
    state.auth = { ...user, actorUuid: ownerUuid };
    await openPage();
    expect(screen.getByLabelText("Weekly slow (%)")).toHaveValue(50);
    fireEvent.change(screen.getByLabelText("Weekly slow (%)"), { target: { value: "40" } });
    fireEvent.click(screen.getByText("Save"));
    await screen.findByText("Using agent override");
    fireEvent.click(screen.getByText("Clear"));
    await screen.findByText("Using company default");
    expect(screen.getByLabelText("Weekly slow (%)")).toHaveValue(50);
    // Allow-listed, not the owner: only the company default, saved through the same action.
    state.auth = { ...user, actorUuid: listedUuid };
    await openPage();
    expect(screen.getAllByLabelText("Weekly slow (%)")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Weekly slow (%)"), { target: { value: "45" } });
    fireEvent.click(screen.getByText("Save"));
    await screen.findByText("Saved");
    expect((await sessionLimits(uuid))?.company).toMatchObject({ source: "default", weeklySlowPercent: 45 });
    expect(await sessionLimits(uuid, { kind: "clear" })).toBeNull();
    state.auth = user;
    await expect(openPage()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(await sessionLimits(uuid)).toBeNull();
    expect(await sessionLimits(uuid, { kind: "clear" })).toBeNull();
    // One entry per changed threshold: default set (4), override set (4), override cleared (4), default changed (1).
    const entries = await db.activity.findMany({ where: { companyUuid }, orderBy: { id: "asc" } });
    expect(entries.map(e => [e.targetType, e.action])).toEqual([
      ...Array(4).fill(["company", "session_limit_set"]),
      ...Array(4).fill(["agent", "session_limit_set"]),
      ...Array(4).fill(["agent", "session_limit_cleared"]),
      ["company", "session_limit_changed"],
    ]);
  } finally {
    vi.unstubAllEnvs();
    await db.activity.deleteMany({ where: { companyUuid } });
    await db.agent.deleteMany({ where: { companyUuid } });
    await db.company.deleteMany({ where: { uuid: companyUuid } });
    await db.$disconnect();
  }
});
