// @vitest-environment jsdom
// The notification preferences form: every toggle the server knows, saved with the others.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";

vi.mock("@/lib/logger-client", () => ({ clientLogger: { error: vi.fn() } }));

import { NotificationPreferencesForm } from "@/components/notification-preferences-form";
import { clientLogger } from "@/lib/logger-client";

const MESSAGES = { en, zh, ja, ko };
const STORED = {
  taskAssigned: true, taskStatusChanged: true, taskVerified: true, taskReopened: true,
  proposalSubmitted: true, proposalApproved: true, proposalRejected: true, ideaClaimed: true, commentAdded: true,
  elaborationRequested: true, elaborationAnswered: true, questionsRequested: true, questionsAnswered: true,
  approvalRequested: true, mentioned: true, pullRequests: true, pendingDigest: true,
};
const fetchMock = vi.fn();
const reply = (data: unknown, ok = true) => ({ ok, json: async () => ({ success: true, data }) });
const saved = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => JSON.parse(init.body));

function renderForm(locale: keyof typeof MESSAGES = "en") {
  return render(
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      <NotificationPreferencesForm />
    </NextIntlClientProvider>,
  );
}

describe("NotificationPreferencesForm", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(clientLogger.error).mockClear();
  });
  // Faked only once the form has loaded: the test library waits with real timers.
  const fakeSaveTimer = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ["en", "Approval Request Events", "Decision requested"],
    ["zh", "审批请求事件", "收到决定请求"],
    ["ja", "承認リクエストイベント", "判断の依頼"],
    ["ko", "승인 요청 이벤트", "결정 요청됨"],
  ] as const)("%s shows the approval request toggle with the stored value", async (locale, group, label) => {
    fetchMock.mockResolvedValue(reply({ ...STORED, approvalRequested: false }));
    renderForm(locale);
    const toggle = await screen.findByLabelText(label);
    expect(screen.getByText(group)).toBeTruthy();
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(fetchMock).toHaveBeenCalledWith("/api/notifications/preferences");
  });

  it("saves the approval request preference together with the others, after a short wait", async () => {
    fetchMock.mockResolvedValue(reply({ ...STORED, taskVerified: false }));
    renderForm();
    const toggle = await screen.findByLabelText("Decision requested");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fakeSaveTimer();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(saved()).toEqual([]);
    // A second change inside the wait replaces the first save.
    fireEvent.click(screen.getByLabelText("Task assigned"));
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(saved()).toEqual([{ ...STORED, taskVerified: false, approvalRequested: false, taskAssigned: false }]);

    fireEvent.click(toggle);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(saved()[1]).toMatchObject({ approvalRequested: true, taskAssigned: false });
  });

  it.each([["en", en], ["zh", zh], ["ja", ja], ["ko", ko]] as const)("%s switches the pull request notifications off with the idea events", async (locale, messages) => {
    fetchMock.mockResolvedValue(reply(STORED));
    renderForm(locale);
    const texts = messages.notifications.preferences;
    const toggle = await screen.findByLabelText(texts.pullRequests);
    expect(screen.getByText(texts.ideaEvents).parentElement!.contains(toggle)).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fakeSaveTimer();
    fireEvent.click(toggle);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(saved()).toEqual([{ ...STORED, pullRequests: false }]);
  });

  it("treats a preference the server did not send as on", async () => {
    const { approvalRequested: _approval, mentioned: _mentioned, pendingDigest: _digest, ...older } = STORED;
    fetchMock.mockResolvedValue(reply(older));
    renderForm();
    expect((await screen.findByLabelText("Decision requested")).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("Daily digest of items waiting on you").getAttribute("aria-checked")).toBe("true");
  });

  it("shows the defaults when the stored preferences cannot be read, and logs a failed save", async () => {
    fetchMock.mockResolvedValueOnce(reply(null, false));
    const first = renderForm();
    const toggle = await screen.findByLabelText("Decision requested");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    first.unmount();

    fetchMock.mockRejectedValueOnce(new Error("offline"));
    renderForm();
    await waitFor(() => expect(clientLogger.error).toHaveBeenCalledTimes(1));
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    const again = await screen.findByLabelText("Decision requested");
    fakeSaveTimer();
    fireEvent.click(again);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(clientLogger.error).toHaveBeenCalledTimes(2);
  });
});

it.each(["en", "zh", "ja", "ko"] as const)("%s says what turning off the pull request messages does", async (locale) => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(reply(STORED));
  renderForm(locale);
  const { pullRequests, pullRequestsHelp } = MESSAGES[locale].notifications.preferences;
  const toggle = await screen.findByLabelText(pullRequests);
  expect(document.getElementById(toggle.getAttribute("aria-describedby")!)!.textContent).toBe(pullRequestsHelp);
  expect(screen.getAllByRole("switch").filter((one) => one.hasAttribute("aria-describedby"))).toHaveLength(1);
  cleanup();
  vi.unstubAllGlobals();
});
