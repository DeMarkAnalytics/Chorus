// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import enFile from "../../../../../../messages/en.json";
import zh from "../../../../../../messages/zh.json";
import { resolveFields, toFieldView, type FieldView } from "@/services/external-comms/config/schema";
import { SLACK_DECLARATION, SLACK_FIELDS } from "@/services/external-comms/providers/slack/settings";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

const en = withProductName(enFile);

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { IntegrationsSettings } from "../integrations-settings";
import IntegrationsSettingsPage from "../page";

const BILL = "22222222-2222-4222-8222-222222222222";
const ANN = "33333333-3333-4333-8333-333333333333";
const OLGA = "44444444-4444-4444-8444-444444444444";
const URL = "/api/external-comms/config/slack";
const GIT_URL = "/api/git-hosts/github/connection";
const admin = { user: { authType: "local", workspaceAdmin: true }, company: { localAuthEnabled: true } };
const users = [
  { uuid: BILL, name: "Bill", email: "bill@example.com" },
  { uuid: ANN, name: "ann", email: "ann@example.com" },
  { uuid: OLGA, name: null, email: "olga@example.com" },
];

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
// Messages are never the server's real ones, so a test that sees translated text proves the code was used.
const fail = (status: number, code: string, problem?: string, fields?: Record<string, string>) =>
  new Response(JSON.stringify({ success: false, error: { code, message: `raw ${problem}`, details: problem && {
    problem: { code: problem },
    ...(fields && { errors: Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, `raw ${field}`])), problems: Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, { code: field }])) }),
  } } }), { status });

function slackView({ values = {}, secrets = {}, env = {}, ...rest }: { values?: Record<string, unknown>; secrets?: Record<string, string>; env?: Record<string, string>; [key: string]: unknown } = {}) {
  return {
    provider: "slack", secretsWritable: true, updatedAt: "2026-12-21T21:10:00.000Z", updatedByName: "BillW", connection: "connected",
    fields: resolveFields(SLACK_DECLARATION, { values, secrets }, env as unknown as NodeJS.ProcessEnv).map(toFieldView) as FieldView[],
    ...rest,
  };
}

let put: (body: { fields: Record<string, unknown> }) => Response | Promise<Response>;
function setup(view: unknown = slackView(), over: Record<string, () => Response> = {}) {
  authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return put(JSON.parse(init.body as string));
    const path = url.split("?")[0];
    if (over[path]) return over[path]();
    if (path === "/api/auth/me") return ok(admin);
    if (path === `${URL}/users`) return ok(users);
    if (path === GIT_URL) return ok({ hostId: "github", connected: true, secretsWritable: true, account: "octo", tokenExpiresAt: null, lastOkAt: null, problem: null, missingPermissions: [] });
    return ok(view);
  });
  return userEvent.setup();
}
const messages = { en, zh };
const mount = (locale: keyof typeof messages = "en") =>
  render(<NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages[locale]}><IntegrationsSettingsPage /></NextIntlClientProvider>);
const OTHER = "/api/external-comms/config/other";
/** The page with a second provider, which uses Slack's texts. */
function mountBoth() {
  const withOther = { ...en, integrations: { ...en.integrations, other: en.integrations.slack } };
  const providers = [{ id: "slack", displayName: "Slack" }, { id: "other", displayName: "Other Chat" }];
  render(<NextIntlClientProvider locale="en" timeZone="UTC" messages={withOther}><IntegrationsSettings gitHosts={[]} providers={providers} /></NextIntlClientProvider>);
}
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
    await user.click(await screen.findByRole("combobox", { name: `${PRODUCT_NAME} user, row 1` }));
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

  it("stages the removal of a stored token until Save, and Keep token or Discard cancels it", async () => {
    const user = setup(slackView({ secrets: { botToken: "xoxb-stored" } }));
    mount();
    const remove = await screen.findByRole("button", { name: "Remove Bot token" });
    expect(document.body).toHaveFocus();
    await user.click(remove);
    const staged = screen.getByLabelText("Bot token — will be removed");
    expect(staged).toHaveValue("Will be removed when you save");
    expect(staged).toHaveAccessibleDescription("The stored token is deleted when you save. Keep token or Discard cancels.");
    expect(row("botToken").getByText("stored")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Replace Bot token" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep Bot token" })).toHaveFocus();
    expect(save()).toBeEnabled();
    expect(writes()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Keep Bot token" }));
    expect((screen.getByLabelText("Bot token") as HTMLInputElement).value).toContain("Token is set — never shown");
    expect(screen.getByRole("button", { name: "Remove Bot token" })).toHaveFocus();
    expect(save()).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Remove Bot token" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByRole("button", { name: "Replace Bot token" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove Bot token" })).not.toHaveFocus();
    expect(save()).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Remove Bot token" }));
    await user.click(save());
    await waitFor(() => expect(writes()).toEqual([{ botToken: null }]));
    await waitFor(() => expect(screen.getByLabelText("Bot token")).toHaveValue("Not set"));
    expect(row("botToken").getByText("default")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Bot token" })).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("xoxb-stored");
  });

  it("hands focus back to Remove only once, and locks the staged field while saving", async () => {
    const stored = { secrets: { botToken: "xoxb-stored" } };
    const user = setup(slackView(stored));
    mount();
    await user.click(await screen.findByRole("button", { name: "Remove Bot token" }));
    await user.click(screen.getByRole("button", { name: "Keep Bot token" }));
    expect(screen.getByRole("button", { name: "Remove Bot token" })).toHaveFocus();
    // Later re-mounts of Remove must not pull focus onto it again.
    await user.click(screen.getByRole("button", { name: "Replace Bot token" }));
    await user.click(row("botToken").getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Remove Bot token" })).not.toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Replace Bot token" }));
    await user.type(screen.getByLabelText("Bot token — replacing"), "xoxb-new");
    put = () => ok(slackView(stored));
    await user.click(save());
    await waitFor(() => expect(writes()).toEqual([{ botToken: "xoxb-new" }]));
    expect(await screen.findByRole("button", { name: "Remove Bot token" })).not.toHaveFocus();

    let answer!: (response: Response) => void;
    put = () => new Promise<Response>(resolve => { answer = resolve; });
    await user.click(screen.getByRole("button", { name: "Remove Bot token" }));
    await user.click(save());
    expect(await screen.findByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep Bot token" })).toBeDisabled();
    await act(async () => { answer(ok(slackView())); });
    await waitFor(() => expect(screen.getByLabelText("Bot token")).toHaveValue("Not set"));
  });

  it("offers Remove only for a stored token", async () => {
    const user = setup(slackView({ secrets: { botToken: "xoxb-stored", appToken: "xapp-shadowed" }, env: { SLACK_APP_TOKEN: "xapp-env" } }));
    mount();
    expect(await screen.findByRole("button", { name: "Remove Bot token" })).toBeInTheDocument();
    // Set by the environment: the API refuses any change, even with a stored value underneath.
    expect(row("appToken").queryByRole("button")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Replace Bot token" }));
    expect(screen.queryByRole("button", { name: "Remove Bot token" })).not.toBeInTheDocument();
    cleanup();

    setup(slackView());
    mount();
    await screen.findByRole("button", { name: "Set Bot token" });
    expect(screen.queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
  });

  it("shows the API's refusal beside a token removed while Slack is enabled, and keeps it staged", async () => {
    const enabled = { values: { enabled: true, adminUserId: "U0ADMIN" }, secrets: { botToken: "xoxb-stored", appToken: "xapp-stored" } };
    const user = setup(slackView(enabled));
    put = ({ fields }) => fields.enabled === false ? ok(slackView({ secrets: { appToken: "xapp-stored" } })) : fail(422, "VALIDATION_ERROR", "invalidConfig", { botToken: "slack.required" });
    mount();
    await user.click(await screen.findByRole("button", { name: "Remove Bot token" }));
    await user.click(save());
    expect(await row("botToken").findByText("Required while Slack is enabled")).toBeInTheDocument();
    const staged = screen.getByLabelText("Bot token — will be removed");
    expect(staged).toHaveAttribute("aria-invalid", "true");
    expect(staged).toHaveAccessibleDescription(/Required while Slack is enabled/);
    expect(screen.getByRole("alert")).toHaveTextContent("Not saved — 1 field is invalid");

    // Nothing was stored, so keeping the token just returns to the stored state.
    await user.click(screen.getByRole("button", { name: "Keep Bot token" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect((screen.getByLabelText("Bot token") as HTMLInputElement).value).toContain("Token is set — never shown");

    await user.click(screen.getByRole("button", { name: "Remove Bot token" }));
    await user.click(screen.getByRole("switch", { name: "Enabled" }));
    await user.click(save());
    await waitFor(() => expect(writes()).toEqual([{ botToken: null }, { enabled: false, botToken: null }]));
    await waitFor(() => expect(screen.getByLabelText("Bot token")).toHaveValue("Not set"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lets a stored token be removed, but not replaced, while CHORUS_SECRETS_KEY is missing", async () => {
    const user = setup(slackView({ secretsWritable: false, secrets: { botToken: "xoxb-stored" } }));
    put = () => ok(slackView({ secretsWritable: false }));
    mount();
    const token = await screen.findByLabelText("Bot token");
    expect(token).toBeDisabled();
    expect(token).toHaveAccessibleDescription("Cannot be replaced until CHORUS_SECRETS_KEY is configured. It can still be removed.");
    expect(screen.getByRole("button", { name: "Replace Bot token" })).toBeDisabled();
    expect(screen.getByLabelText("App-level token")).toHaveAccessibleDescription("Disabled until CHORUS_SECRETS_KEY is configured.");
    expect(screen.queryByRole("button", { name: "Remove App-level token" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove Bot token" }));
    expect(screen.getByLabelText("Bot token — will be removed")).toHaveAccessibleDescription(/A new token cannot be stored until CHORUS_SECRETS_KEY is configured/);
    await user.click(save());
    await waitFor(() => expect(writes()).toEqual([{ botToken: null }]));
    await waitFor(() => expect(screen.getByRole("button", { name: "Set Bot token" })).toBeDisabled());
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
    put = () => fail(422, "VALIDATION_ERROR", "invalidConfig", { opsEntity: "slack.entityMissing", watchdogRetryMax: "slack.brandNew" });
    mount();
    await user.type(await screen.findByLabelText("Ops entity"), "task:nope");
    await user.click(save());
    expect(await row("opsEntity").findByText("No such task or idea in this workspace")).toBeInTheDocument();
    expect(row("watchdogRetryMax").getByText("raw slack.brandNew")).toBeInTheDocument();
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
    put = () => fail(422, "RELOAD_REJECTED", "slack.unreachable", {});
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
    [401, "UNAUTHORIZED", "unauthenticated", "Sign in again"],
    [403, "FORBIDDEN", "adminRequired", "Only workspace admins"],
    [403, "FORBIDDEN", "notAvailable", "EXTERNAL_COMMS_SLACK_COMPANY_UUID"],
    [409, "CONFLICT", "conflict", "reload and retry"],
  ])("explains a %d on save", async (status, code, problem, shown) => {
    const user = setup();
    put = () => fail(status, code, problem);
    mount();
    await user.click(await screen.findByRole("switch", { name: "Enabled" }));
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(shown);
    // The config changed elsewhere, so the previous one may no longer be running.
    if (code === "CONFLICT" || problem === "notAvailable") expect(screen.getByRole("alert")).not.toHaveTextContent("still running");
    else expect(screen.getByRole("alert")).toHaveTextContent("still running");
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
    put = () => fail(422, "VALIDATION_ERROR", "invalidConfig", { botToken: "slack.required" });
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

  it("names mapped users and stays unedited", async () => {
    setup(slackView({ values: { identityMap: { U0ABC123: OLGA } } }));
    mount();
    await waitFor(() => expect(screen.getByRole("combobox", { name: `${PRODUCT_NAME} user, row 1` })).toHaveTextContent("olga@example.com"));
    expect(save()).toBeDisabled();
  });

  it("takes user UUIDs as text when the user list cannot be loaded", async () => {
    setup(slackView({ values: { identityMap: { U0ABC123: ANN } } }), { [`${URL}/users`]: () => fail(500, "INTERNAL_ERROR") });
    mount();
    expect(await screen.findByRole("textbox", { name: `${PRODUCT_NAME} user, row 1` })).toHaveValue(ANN);
  });

  it("does not load or show settings for non-admins", async () => {
    setup(slackView(), { "/api/auth/me": () => ok({ ...admin, user: { authType: "local", workspaceAdmin: false } }) });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Only workspace admins");
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(authFetch.mock.calls.some(([url]) => url === URL)).toBe(false);
  });

  it("explains the owner env var when the integration is not bound to this workspace, and does not poll it", async () => {
    const intervals = vi.spyOn(globalThis, "setInterval");
    setup(slackView(), { [URL]: () => fail(403, "FORBIDDEN", "notAvailable") });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("EXTERNAL_COMMS_SLACK_COMPANY_UUID");
    expect(screen.queryByRole("form", { name: "Slack settings" })).not.toBeInTheDocument();
    expect(intervals.mock.calls.filter(([, delay]) => delay === 10_000)).toEqual([]);
    intervals.mockRestore();
  });

  it("offers a retry when loading fails", async () => {
    let attempts = 0;
    const user = setup(slackView(), { [URL]: () => ++attempts === 1 ? fail(500, "INTERNAL_ERROR") : ok(slackView()) });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the integration settings");
    expect(screen.queryByText("Slack")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("form", { name: "Slack settings" })).toBeInTheDocument();
  });

  it.each([["connected", "Connected · Socket Mode"], ["disconnected", "Not connected"], ["disabled", "Disabled"]])("shows the %s state on the Slack card", async (connection, text) => {
    setup(slackView({ connection }));
    mount();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("lists the registered providers, then the ones that do not exist yet, then the Git hosts", async () => {
    setup();
    mount();
    await screen.findByRole("form", { name: "Slack settings" });
    await screen.findByRole("form", { name: "GitHub settings" });
    expect(screen.getAllByRole("listitem").map(card => card.querySelector("p")!.textContent)).toEqual(["Slack", "Microsoft Teams", "Email (SMTP)", "GitHub"]);
  });

  it("shows the Git hosts when the messaging settings can't be loaded, and to admins only", async () => {
    setup(slackView(), { [URL]: () => fail(500, "INTERNAL_ERROR") });
    mount();
    expect(await screen.findByRole("form", { name: "GitHub settings" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load the integration settings");
    cleanup();
    authFetch.mockClear();
    setup(slackView(), { "/api/auth/me": () => ok({ ...admin, user: { ...admin.user, workspaceAdmin: false } }) });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Only workspace admins");
    expect(authFetch.mock.calls.filter(([url]) => url === GIT_URL)).toEqual([]);
  });

  it("replaces a card for a service that is not available with its registered provider", async () => {
    setup(slackView(), { "/api/external-comms/config/teams": () => ok({ ...slackView({ connection: "disabled" }), provider: "teams" }) });
    const withTeams = { ...en, integrations: { ...en.integrations, teams: { ...en.integrations.slack, ...en.integrations.teams } } };
    render(<NextIntlClientProvider locale="en" timeZone="UTC" messages={withTeams}><IntegrationsSettings gitHosts={[]} providers={[{ id: "teams", displayName: "Teams" }]} /></NextIntlClientProvider>);
    await screen.findByRole("form", { name: "Teams settings" });
    expect(screen.getAllByRole("listitem").map(card => card.querySelector("p")!.textContent)).toEqual(["Teams", "Email (SMTP)"]);
  });

  it("shows the settings of the provider that is chosen", async () => {
    const other = { ...slackView({ connection: "disabled", values: { watchdogErrorStorm: 7 } }), provider: "other" };
    const user = setup(slackView(), { [OTHER]: () => ok(other) });
    mountBoth();
    await screen.findByRole("form", { name: "Slack settings" });
    const card = within(screen.getAllByRole("listitem")[1]);
    expect(card.getByText("Disabled")).toBeInTheDocument();
    await user.click(card.getByRole("link", { name: "Configure →" }));
    expect(screen.getByRole("form", { name: "Other Chat settings" })).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Slack settings" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Errors before rebuild")).toHaveValue("7");
  });

  describe("with a second provider", () => {
    const other = { ...slackView(), provider: "other" };
    const down = () => fail(500, "INTERNAL_ERROR");
    const cards = () => screen.getAllByRole("listitem").map(card => within(card));

    it("shows a failed load on that provider's card only, and the other one still saves", async () => {
      const user = setup(slackView(), { [URL]: down, [OTHER]: () => ok(other) });
      put = () => ok(other);
      mountBoth();
      await screen.findByRole("form", { name: "Other Chat settings" });
      const [slackCard, otherCard] = cards();
      expect(screen.getAllByRole("alert")).toEqual([slackCard.getByRole("alert")]);
      expect(slackCard.getByRole("alert")).toHaveTextContent("Could not load");
      expect(slackCard.queryByText("Disabled")).not.toBeInTheDocument();
      expect(otherCard.getByRole("link", { name: "Configure →" })).toBeInTheDocument();
      await user.type(screen.getByLabelText("Ops entity"), "task:x");
      await user.click(save());
      await waitFor(() => expect(writes()).toEqual([{ opsEntity: "task:x" }]));
      expect(authFetch.mock.calls.find(([, init]) => init?.method === "PUT")![0]).toBe(OTHER);
    });

    it("retries only the provider that failed, and keeps edits of the other one", async () => {
      let attempts = 0;
      const user = setup(slackView(), { [OTHER]: () => ++attempts < 3 ? down() : ok(other) });
      mountBoth();
      await user.type(await screen.findByLabelText("Ops entity"), "task:x");
      await user.click(cards()[1].getByRole("button", { name: "Retry" }));
      await cards()[1].findByRole("alert");
      await user.click(cards()[1].getByRole("button", { name: "Retry" }));
      expect(await cards()[1].findByRole("link", { name: "Configure →" })).toBeInTheDocument();
      expect(attempts).toBe(3);
      expect(authFetch.mock.calls.filter(([url]) => url === URL)).toHaveLength(1);
      expect(screen.getByLabelText("Ops entity")).toHaveValue("task:x");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("keeps the focus on Retry while it loads, and starts only one load", async () => {
      let answer = (_: Response) => {};
      const user = setup(slackView(), { [OTHER]: down });
      mountBoth();
      const button = await screen.findByRole("button", { name: "Retry" });
      const load = authFetch.getMockImplementation()!;
      authFetch.mockImplementation((url: string, init?: RequestInit) => url === OTHER ? new Promise<Response>(resolve => { answer = resolve; }) : load(url, init));
      authFetch.mockClear();
      await user.click(button);
      await user.click(button);
      expect(authFetch.mock.calls.filter(([url]) => url === OTHER)).toHaveLength(1);
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toBeEnabled();
      await act(async () => answer(down()));
      expect(button).toHaveFocus();
      expect(cards()[1].getByRole("alert")).toBeInTheDocument();
    });

    it("applies being signed out to the whole page, on load and on retry", async () => {
      const signedOut = () => fail(401, "UNAUTHORIZED", "unauthenticated");
      setup(slackView(), { [OTHER]: signedOut });
      mountBoth();
      expect(await screen.findByRole("link", { name: "Back to Settings" })).toBeInTheDocument();
      expect(screen.queryByRole("form")).not.toBeInTheDocument();
      cleanup();

      let attempts = 0;
      const user = setup(slackView(), { [OTHER]: () => ++attempts === 1 ? down() : signedOut() });
      mountBoth();
      await user.click(await screen.findByRole("button", { name: "Retry" }));
      expect(await screen.findByRole("link", { name: "Back to Settings" })).toBeInTheDocument();
      expect(screen.queryByRole("form")).not.toBeInTheDocument();
    });
  });

  it("keeps edits, and loads nothing again, when the server page is refreshed", async () => {
    const user = setup();
    const page = () => <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}><IntegrationsSettings gitHosts={[]} providers={[{ id: "slack", displayName: "Slack" }]} /></NextIntlClientProvider>;
    const { rerender } = render(page());
    await user.type(await screen.findByLabelText("Admin Slack user"), "U0EDIT");
    const loads = () => authFetch.mock.calls.filter(([url]) => url === URL).length;
    const before = loads();
    rerender(page());
    await act(async () => {});
    expect(screen.getByLabelText("Admin Slack user")).toHaveValue("U0EDIT");
    expect(loads()).toBe(before);
  });

  it("renders in Chinese, including API errors", async () => {
    const user = setup(slackView({ env: { SLACK_APP_TOKEN: "xapp-1" } }));
    put = () => fail(422, "VALIDATION_ERROR", "invalidConfig", { adminUserId: "slack.required" });
    mount("zh");
    expect(await screen.findByRole("heading", { name: "集成", level: 1 })).toBeInTheDocument();
    expect(await screen.findByText("环境变量覆盖 · SLACK_APP_TOKEN")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "启用" }));
    await user.click(screen.getByRole("button", { name: "保存更改" }));
    expect(await row("adminUserId").findByText("启用 Slack 时必填")).toBeInTheDocument();
  });
});
