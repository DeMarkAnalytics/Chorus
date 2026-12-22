// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../messages/en.json";
import zh from "../../../../../../messages/zh.json";
import { resolveFields, toFieldView, type FieldView } from "@/services/external-comms/config/schema";
import { SLACK_DECLARATION, SLACK_FIELDS } from "@/services/external-comms/config/slack-config";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import IntegrationsSettingsPage from "../page";

const BILL = "22222222-2222-4222-8222-222222222222";
const ANN = "33333333-3333-4333-8333-333333333333";
const URL = "/api/external-comms/config/slack";
const admin = { user: { authType: "local", workspaceAdmin: true }, company: { localAuthEnabled: true } };
const users = [
  { uuid: BILL, name: "Bill", username: "bill", email: "bill@example.com", status: "active" },
  { uuid: ANN, name: null, username: "ann", email: "ann@example.com", status: "active" },
  { uuid: "44444444-4444-4444-8444-444444444444", name: "Gone", username: "gone", email: "gone@example.com", status: "disabled" },
];

const ok = (data: unknown, meta?: unknown) => new Response(JSON.stringify({ success: true, data, meta }));
const fail = (status: number, code: string, message: string, errors?: Record<string, string>) =>
  new Response(JSON.stringify({ success: false, error: { code, message, details: errors && { errors } } }), { status });

function slackView({ values = {}, secrets = {}, env = {}, ...rest }: { values?: Record<string, unknown>; secrets?: Record<string, string>; env?: Record<string, string>; [key: string]: unknown } = {}) {
  return {
    provider: "slack", secretsWritable: true, updatedAt: "2026-12-21T21:10:00.000Z", updatedByName: "BillW", connection: "connected",
    fields: resolveFields(SLACK_DECLARATION, { values, secrets }, env as unknown as NodeJS.ProcessEnv).map(toFieldView) as FieldView[],
    ...rest,
  };
}

let put: (body: { fields: Record<string, unknown> }) => Response;
function setup(view: unknown = slackView(), over: Record<string, () => Response> = {}) {
  authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return put(JSON.parse(init.body as string));
    const path = url.split("?")[0];
    if (over[path]) return over[path]();
    if (path === "/api/auth/me") return ok(admin);
    if (path === "/api/workspace/users") return ok(users, { total: users.length });
    return ok(view);
  });
  return userEvent.setup();
}
const messages = { en, zh };
const mount = (locale: keyof typeof messages = "en") =>
  render(<NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages[locale]}><IntegrationsSettingsPage /></NextIntlClientProvider>);
const writes = () => authFetch.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => JSON.parse(init.body).fields);
const versions = () => authFetch.mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => JSON.parse(init.body).updatedAt);
const row = (key: string) => within(document.querySelector<HTMLElement>(`[data-field="${key}"]`)!);
const save = () => screen.getByRole("button", { name: "Save changes" });

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.releasePointerCapture = vi.fn();
});
beforeEach(() => { authFetch.mockReset(); put = () => ok(slackView()); });
afterEach(cleanup);

describe("integrations settings page", () => {
  it("renders every field of the Slack schema and saves an edit of every type", async () => {
    const user = setup();
    mount();
    await screen.findByRole("form", { name: "Slack settings" });
    for (const { key } of SLACK_FIELDS) expect(document.querySelector(`[data-field="${key}"]`), key).toBeInTheDocument();
    expect(save()).toBeDisabled();

    await user.click(screen.getByRole("switch", { name: "Enabled" }));
    await user.type(screen.getByLabelText("Admin Slack user"), "U0ADMIN");
    const window = screen.getByLabelText("Subscription window");
    expect(window).toHaveValue("14d");
    await user.clear(window);
    await user.type(window, "36h");
    const storm = screen.getByLabelText("Errors before rebuild");
    await user.clear(storm);
    await user.type(storm, "7");
    await user.click(screen.getByRole("button", { name: "Add mapping" }));
    await user.type(screen.getByLabelText("Slack user ID, row 1"), "U0ABC123");
    await user.click(await screen.findByRole("combobox", { name: "Chorus user, row 1" }));
    expect(screen.queryByRole("option", { name: /Gone/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("option", { name: "Bill (bill@example.com)" }));
    await user.click(screen.getByRole("button", { name: "Set Bot token" }));
    await user.type(screen.getByLabelText("Bot token — replacing"), "xoxb-new");
    await user.click(save());

    await waitFor(() => expect(writes()).toEqual([{
      enabled: true, adminUserId: "U0ADMIN", subscriptionWindow: 129_600_000, watchdogErrorStorm: 7, identityMap: { U0ABC123: BILL }, botToken: "xoxb-new",
    }]));
    await waitFor(() => expect(save()).toBeDisabled());
    expect(document.body.innerHTML).not.toContain("xoxb-new");
  }, 20_000);

  it("shows env-set fields read-only with a badge naming the variable", async () => {
    setup(slackView({ env: { EXTERNAL_COMMS_SLACK_ENABLED: "true", SLACK_APP_TOKEN: "xapp-secret", EXTERNAL_COMMS_SLACK_ADMIN_USER_ID: "U0ENV" } }));
    mount();
    expect(await screen.findByRole("switch", { name: "Enabled" })).toBeDisabled();
    expect(row("enabled").getByText("env override · EXTERNAL_COMMS_SLACK_ENABLED")).toBeInTheDocument();
    expect(screen.getByLabelText("Admin Slack user")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Admin Slack user")).toHaveValue("U0ENV");
    expect(row("appToken").getByText("env override · SLACK_APP_TOKEN")).toBeInTheDocument();
    expect(row("appToken").queryByRole("button")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("xapp-secret");
  });

  it("never shows a stored token, and replacing starts from an empty input", async () => {
    const user = setup(slackView({ secrets: { botToken: "xoxb-stored" } }));
    mount();
    const token = await screen.findByLabelText("Bot token");
    expect(token).toHaveAttribute("readonly");
    expect((token as HTMLInputElement).value).toContain("Token is set — never shown");
    expect(document.body.innerHTML).not.toContain("xoxb-stored");
    await user.click(screen.getByRole("button", { name: "Replace Bot token" }));
    expect(screen.getByLabelText("Bot token — replacing")).toHaveValue("");
    expect(screen.getByLabelText("Bot token — replacing")).toHaveAttribute("type", "password");
    await user.click(row("botToken").getByRole("button", { name: "Cancel" }));
    expect(save()).toBeDisabled();
  });

  it("disables token fields and names CHORUS_SECRETS_KEY when secrets cannot be stored", async () => {
    setup(slackView({ secretsWritable: false }));
    mount();
    expect(await screen.findByLabelText("Bot token")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Set Bot token" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Set App-level token" })).toBeDisabled();
    expect(screen.getByRole("note")).toHaveTextContent("CHORUS_SECRETS_KEY is not set");
    expect(screen.getByLabelText("Ops entity")).toBeEnabled();
  });

  it("shows API validation errors next to their fields and keeps the edits", async () => {
    const user = setup();
    put = () => fail(422, "VALIDATION_ERROR", "Invalid configuration", { opsEntity: "No such task or idea in this workspace", watchdogRetryMax: "A brand new message" });
    mount();
    await user.type(await screen.findByLabelText("Ops entity"), "task:nope");
    await user.click(save());
    expect(await row("opsEntity").findByText("No such task or idea in this workspace")).toBeInTheDocument();
    expect(row("watchdogRetryMax").getByText("A brand new message")).toBeInTheDocument();
    expect(screen.getByLabelText("Ops entity")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Ops entity")).toHaveAccessibleDescription(/No such task or idea/);
    expect(screen.getByLabelText("Ops entity")).toHaveValue("task:nope");
    expect(screen.getByRole("alert")).toHaveTextContent("Not saved — 2 fields are invalid");
  });

  it("checks durations, ranges and mapping rows before calling the API", async () => {
    const user = setup();
    mount();
    const window = await screen.findByLabelText("Subscription window");
    await user.clear(window);
    await user.type(window, "400d");
    const storm = screen.getByLabelText("Errors before rebuild");
    await user.clear(storm);
    await user.type(storm, "many");
    const retry = screen.getByLabelText("Minimum retry delay");
    await user.clear(retry);
    await user.type(retry, "soon");
    await user.click(screen.getByRole("button", { name: "Add mapping" }));
    await user.type(screen.getByLabelText("Slack user ID, row 1"), "U0ABC123");
    await user.click(save());
    expect(row("subscriptionWindow").getByText("Must be between 1h and 365d.")).toBeInTheDocument();
    expect(row("watchdogErrorStorm").getByText("Enter a number.")).toBeInTheDocument();
    expect(row("watchdogRetryMin").getByText(/Enter a duration/)).toBeInTheDocument();
    expect(row("identityMap").getByText(/Fill in both columns/)).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it("clears a saved value when its text is emptied, and discards edits", async () => {
    const user = setup(slackView({ values: { watchdogErrorStorm: 7, identityMap: { U0ABC123: BILL } } }));
    mount();
    const storm = await screen.findByLabelText("Errors before rebuild");
    await user.clear(storm);
    await user.click(screen.getByRole("button", { name: "Remove mapping 1" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(storm).toHaveValue("7");
    expect(screen.getByLabelText("Slack user ID, row 1")).toHaveValue("U0ABC123");
    await user.clear(storm);
    await user.click(save());
    await waitFor(() => expect(writes()).toEqual([{ watchdogErrorStorm: null }]));
  });

  it("reports a failure that names no field, and one without a usable response", async () => {
    const user = setup();
    put = () => fail(422, "RELOAD_REJECTED", "Could not reach Slack to verify the tokens", {});
    mount();
    await user.click(await screen.findByRole("switch", { name: "Enabled" }));
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach Slack to verify the tokens");
    put = () => { throw new Error("offline"); };
    await user.click(save());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("may or may not have been applied"));
    expect(screen.getByRole("alert")).not.toHaveTextContent("previous config");
  });

  it.each([
    [401, "UNAUTHORIZED", "Authentication required", "Sign in again"],
    [403, "FORBIDDEN", "Workspace admin access required", "Only workspace admins"],
    [403, "FORBIDDEN", "This integration is not available to this workspace", "EXTERNAL_COMMS_SLACK_COMPANY_UUID"],
    [409, "CONFLICT", "The configuration changed while saving; reload and retry", "reload and retry"],
  ])("explains a %d on save", async (status, code, message, shown) => {
    const user = setup();
    put = () => fail(status, code, message);
    mount();
    await user.click(await screen.findByRole("switch", { name: "Enabled" }));
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(shown);
    // The config changed elsewhere, so the previous one may no longer be running.
    if (code === "CONFLICT" || message.startsWith("This integration")) expect(screen.getByRole("alert")).not.toHaveTextContent("still running");
  });

  it("sends the version returned by the last save", async () => {
    const user = setup();
    put = () => ok(slackView({ updatedAt: "2026-12-22T09:00:00.000Z" }));
    mount();
    await user.click(await screen.findByRole("switch", { name: "Enabled" }));
    await user.click(save());
    await waitFor(() => expect(save()).toBeDisabled());
    await user.click(screen.getByRole("switch", { name: "Enabled" }));
    await user.click(save());
    await waitFor(() => expect(versions()).toEqual(["2026-12-21T21:10:00.000Z", "2026-12-22T09:00:00.000Z"]));
  });

  it("can discard a failure after the edit is undone, and an emptied default", async () => {
    const user = setup();
    put = () => fail(422, "VALIDATION_ERROR", "Invalid configuration", { botToken: "Required while Slack is enabled" });
    mount();
    const toggle = await screen.findByRole("switch", { name: "Enabled" });
    await user.click(toggle);
    await user.click(save());
    await screen.findByRole("alert");
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const window = screen.getByLabelText("Subscription window");
    await user.clear(window);
    expect(save()).toBeDisabled();
    expect(window).toHaveAttribute("placeholder", "14d");
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(window).toHaveValue("14d");
  });

  it("sends the version it loaded, and follows the live connection without dropping edits", async () => {
    const intervals = vi.spyOn(globalThis, "setInterval");
    let current = slackView({ connection: "disconnected" });
    const user = setup(null, { [URL]: () => ok(current) });
    mount();
    await screen.findByText("Not connected");
    await user.type(screen.getByLabelText("Ops entity"), "task:x");
    // Another admin saved meanwhile: adopting that version here would let this page overwrite it.
    current = slackView({ connection: "connected", updatedAt: "2026-12-22T09:00:00.000Z" });
    const refresh = intervals.mock.calls.find(([, delay]) => delay === 10_000)![0] as () => Promise<void>;
    await act(async () => { await refresh(); });
    expect(screen.getByText("Connected · Socket Mode")).toBeInTheDocument();
    expect(screen.getByLabelText("Ops entity")).toHaveValue("task:x");
    await user.click(save());
    expect(versions()).toEqual(["2026-12-21T21:10:00.000Z"]);
    intervals.mockRestore();
  });

  it("names mapped users from every page of the user list and stays unedited", async () => {
    setup(slackView({ values: { identityMap: { U0ABC123: ANN } } }));
    const base = authFetch.getMockImplementation()!;
    authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/workspace/users")) return base(url, init);
      return url.includes("page=1&") ? ok([users[0]], { total: 101 }) : ok([users[1]], { total: 101 });
    });
    mount();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Chorus user, row 1" })).toHaveTextContent("ann (ann@example.com)"));
    expect(save()).toBeDisabled();
  });

  it("takes user UUIDs as text when the user list cannot be loaded", async () => {
    setup(slackView({ values: { identityMap: { U0ABC123: ANN } } }), { "/api/workspace/users": () => fail(500, "INTERNAL_ERROR", "x") });
    mount();
    expect(await screen.findByRole("textbox", { name: "Chorus user, row 1" })).toHaveValue(ANN);
  });

  it("does not load or show settings for non-admins", async () => {
    setup(slackView(), { "/api/auth/me": () => ok({ ...admin, user: { authType: "local", workspaceAdmin: false } }) });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Only workspace admins");
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(authFetch.mock.calls.some(([url]) => url === URL)).toBe(false);
  });

  it("explains the owner env var when the integration is not bound to this workspace", async () => {
    setup(slackView(), { [URL]: () => fail(403, "FORBIDDEN", "This integration is not available to this workspace") });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("EXTERNAL_COMMS_SLACK_COMPANY_UUID");
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
  });

  it("offers a retry when loading fails", async () => {
    let attempts = 0;
    const user = setup(slackView(), { [URL]: () => ++attempts === 1 ? fail(500, "INTERNAL_ERROR", "x") : ok(slackView()) });
    mount();
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("form", { name: "Slack settings" })).toBeInTheDocument();
  });

  it.each([["connected", "Connected · Socket Mode"], ["disconnected", "Not connected"], ["disabled", "Disabled"]])("shows the %s state on the Slack card", async (connection, text) => {
    setup(slackView({ connection }));
    mount();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("renders in Chinese, including API errors", async () => {
    const user = setup(slackView({ env: { SLACK_APP_TOKEN: "xapp-1" } }));
    put = () => fail(422, "VALIDATION_ERROR", "Invalid configuration", { adminUserId: "Required while Slack is enabled" });
    mount("zh");
    expect(await screen.findByRole("heading", { name: "集成", level: 1 })).toBeInTheDocument();
    expect(await screen.findByText("环境变量覆盖 · SLACK_APP_TOKEN")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "启用" }));
    await user.click(screen.getByRole("button", { name: "保存更改" }));
    expect(await row("adminUserId").findByText("启用 Slack 时必填")).toBeInTheDocument();
  });
});
