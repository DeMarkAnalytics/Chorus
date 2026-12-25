// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../messages/en.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import zh from "../../../../../messages/zh.json";

const actions = vi.hoisted(() => ({
  getApiKeysAction: vi.fn(),
  getOwnDesignPermissionsAction: vi.fn(),
  createAgentAndKeyAction: vi.fn(),
  deleteApiKeyAction: vi.fn(),
  getAgentSessionsAction: vi.fn(),
  closeSessionAction: vi.fn(),
  reopenSessionAction: vi.fn(),
  updateAgentAction: vi.fn(),
}));
vi.mock("../actions", () => actions);
vi.mock("@/contexts/locale-context", () => ({ useLocale: () => ({ locale: "en", setLocale: vi.fn() }) }));
vi.mock("@/components/workspace-users-navigation", () => ({ IntegrationsSettingsCard: () => null }));
vi.mock("@/components/user-avatar-settings", () => ({ UserAvatarSettings: () => null }));
vi.mock("@/components/user-name-settings", () => ({ UserNameSettings: () => null }));
vi.mock("@/components/pixel-view-settings", () => ({ PixelViewSettings: () => null }));
vi.mock("@/components/resource-links", () => ({ ResourceLinks: () => null }));
vi.mock("@/components/notification-preferences-form", () => ({ NotificationPreferencesForm: () => null }));
vi.mock("@/components/AgentCreateForm", () => ({ AgentCreateForm: () => null }));
import SettingsPage from "../page";

const messages = { en, ja, ko, zh };

function apiKey(uuid: string, agentUuid: string, name: string) {
  return {
    uuid, agentUuid, name, keyPrefix: `cho_${uuid}`, lastUsed: null, expiresAt: null,
    createdAt: "2026-12-01T00:00:00Z", roles: ["developer_agent"], permissions: [], effectivePermissions: [], persona: null,
  };
}

function mount(locale: keyof typeof messages = "en") {
  render(<NextIntlClientProvider locale={locale} messages={messages[locale]}><SettingsPage /></NextIntlClientProvider>);
  return userEvent.setup();
}

async function openDialog(user: ReturnType<typeof userEvent.setup>, row: number, label = "Delete Agent") {
  await user.click((await screen.findAllByRole("button", { name: label }))[row]);
  return screen.getByRole("alertdialog");
}

beforeEach(() => {
  // The page lists keys, so Scout, which has two, has two rows.
  actions.getApiKeysAction.mockResolvedValue({
    success: true,
    data: [apiKey("key-1", "agent-1", "Scout"), apiKey("key-2", "agent-2", "Ranger"), apiKey("key-3", "agent-1", "Scout")],
  });
  actions.getOwnDesignPermissionsAction.mockResolvedValue(["design:read"]);
  actions.deleteApiKeyAction.mockResolvedValue({ success: true });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe("deleting an agent from settings", () => {
  it.each([
    ["en", "Delete Agent", "all its API keys", "Its Assigned and In Progress tasks and its unfinished ideas will be released", "cannot be undone"],
    ["ja", "エージェントを削除", "すべての API キー", "「割り当て済み」と「進行中」の課題、および未完了の着想は担当が解除され", "取り消せません"],
    ["ko", "에이전트 삭제", "모든 API 키", "“배정됨” 및 “진행 중” 상태의 작업과 완료되지 않은 아이디어는 해제되어", "되돌릴 수 없습니다"],
    ["zh", "删除智能体", "所有 API 密钥", "「已分配」和「进行中」的任务以及未完成的想法将被释放", "无法撤销"],
  ] as const)("names the agent and says what is deleted and released in %s", async (locale, button, keys, released, final) => {
    const user = mount(locale);
    const dialog = await openDialog(user, 0, button);

    expect(within(dialog).getByRole("heading")).toHaveTextContent("Scout");
    const description = document.getElementById(dialog.getAttribute("aria-describedby")!)!;
    for (const text of ["Scout", keys, released, final]) expect(description).toHaveTextContent(text);
    expect(within(dialog).getByRole("button", { name: button })).toBeInTheDocument();
  });

  it("removes every row of the deleted agent and keeps the others", async () => {
    const user = mount();
    const dialog = await openDialog(user, 0);
    await user.click(within(dialog).getByRole("button", { name: "Delete Agent" }));

    await waitFor(() => expect(screen.queryByText("Scout")).not.toBeInTheDocument());
    expect(screen.getByText("Ranger")).toBeInTheDocument();
    expect(actions.deleteApiKeyAction).toHaveBeenCalledExactlyOnceWith("key-1");
  });

  it("keeps every row when the delete is refused", async () => {
    actions.deleteApiKeyAction.mockResolvedValue({ success: false, error: "API key not found" });
    const user = mount();
    const dialog = await openDialog(user, 0);
    await user.click(within(dialog).getByRole("button", { name: "Delete Agent" }));

    await waitFor(() => expect(actions.deleteApiKeyAction).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getAllByText("Scout")).toHaveLength(2);
  });
});
