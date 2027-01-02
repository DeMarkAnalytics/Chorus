// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enFile from "../../../../messages/en.json";
import jaFile from "../../../../messages/ja.json";
import koFile from "../../../../messages/ko.json";
import zhFile from "../../../../messages/zh.json";
import { PRODUCT_NAME } from "@/lib/brand";
import { withProductName } from "@/i18n/product-name";

// The messages name the product with a marker; the app fills it in when it loads them.
const [en, ja, ko, zh] = [enFile, jaFile, koFile, zhFile].map((file) => withProductName(file)) as [typeof enFile, typeof jaFile, typeof koFile, typeof zhFile];

const { authFetch, toast } = vi.hoisted(() => ({ authFetch: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast: { success: toast } }));
import { GitHostSettings } from "../git-host-settings";

const URL = "/api/git-hosts/github/connection";
const TOKEN = "github_pat_SECRET";
const texts = en.integrations.gitHosts;
const none = { hostId: "github", connected: false, secretsWritable: true, account: null, tokenExpiresAt: null, lastOkAt: null, problem: null, envVar: null, missingPermissions: [] as string[], permissionsHelpUrl: "https://example.com/help" };
const connected = { ...none, connected: true, account: "octo", lastOkAt: "2026-12-25T10:00:00.000Z", tokenExpiresAt: "2027-01-31T09:30:00.000Z" };
const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
const fail = (status: number, code: string) => new Response(JSON.stringify({ success: false, error: { code, message: `raw ${code}` } }), { status });

let change: () => Response | Promise<Response>;
const messages = { en, zh, ja, ko };
function mount(view: object, locale: keyof typeof messages = "en") {
  authFetch.mockImplementation(async (_url: string, init?: RequestInit) => init?.method ? change() : ok(view));
  render(<NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages[locale]}><GitHostSettings hosts={[{ id: "github", displayName: "GitHub" }]} /></NextIntlClientProvider>);
  return userEvent.setup();
}
const changes = () => authFetch.mock.calls.filter(([, init]) => init?.method).map(([url, init]) => [url, init.method, init.body && JSON.parse(init.body)]);

beforeEach(() => { authFetch.mockReset(); toast.mockReset(); change = () => ok(connected); });
afterEach(cleanup);

describe("Git host settings", () => {
  it("connects with a token and never shows it again", async () => {
    const user = mount(none);
    const input = await screen.findByLabelText("Access token");
    expect(within(screen.getByRole("listitem")).getByText("Not connected")).toBeInTheDocument();
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAccessibleDescription(expect.stringContaining("three permissions, all read-only: Pull requests, Actions and Commit statuses"));
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    await user.type(input, TOKEN);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByText("octo")).toBeInTheDocument();
    expect(changes()).toEqual([[URL, "PUT", { token: TOKEN }]]);
    expect(within(screen.getByRole("listitem")).getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByLabelText(/access token/i)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("SECRET");
    expect(toast).toHaveBeenCalledWith("GitHub is connected");
  });

  it("shows the account, the last read and the expiry, and leaves out an unknown expiry", async () => {
    mount(connected);
    expect(await screen.findByText("Token expires")).toBeInTheDocument();
    expect(screen.getByText(/Dec 25, 2026/)).toBeInTheDocument();
    expect(screen.getByText(/Jan 31, 2027/)).toBeInTheDocument();
    cleanup();
    mount({ ...connected, tokenExpiresAt: null });
    expect(await screen.findByText("octo")).toBeInTheDocument();
    expect(screen.queryByText("Token expires")).not.toBeInTheDocument();
  });

  it("replaces a token, or cancels without a request", async () => {
    const user = mount(connected);
    await user.click(await screen.findByRole("button", { name: "Replace token" }));
    expect(screen.getByLabelText("New access token")).toHaveFocus();
    await user.type(screen.getByLabelText("New access token"), "x");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(changes()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Replace token" }));
    expect(screen.getByLabelText("New access token")).toHaveValue("");
    change = () => ok({ ...connected, account: "hubber" });
    await user.type(screen.getByLabelText("New access token"), `${TOKEN}{Enter}`);
    expect(await screen.findByText("hubber")).toBeInTheDocument();
  });

  it.each([
    [422, "TOKEN_FORMAT", texts.github.tokenFormat], [422, "TOKEN_REJECTED", "GitHub rejected the token. Check"], [422, "RATE_LIMITED", "GitHub's rate limit"],
    [422, "TIMEOUT", "GitHub did not answer in time"], [422, "UPSTREAM", "GitHub could not check"], [409, "SECRETS_UNAVAILABLE", "CHORUS_SECRETS_KEY is not set"],
    [401, "UNAUTHORIZED", "Sign in again"], [403, "FORBIDDEN", "Only workspace admins"], [500, "INTERNAL_ERROR", "did not confirm"],
  ])("explains %s %s and keeps the connection on screen", async (status, code, text) => {
    const user = mount(connected);
    await user.click(await screen.findByRole("button", { name: "Replace token" }));
    await user.type(screen.getByLabelText("New access token"), TOKEN);
    change = () => fail(status, code);
    await user.click(screen.getByRole("button", { name: "Replace token" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(screen.getByRole("alert")).not.toHaveTextContent("raw");
    expect(screen.getByText("octo")).toBeInTheDocument();
    if (status < 500) expect(screen.getByRole("alert")).toHaveTextContent("The connection has not changed.");
  });

  it("says that a change is not confirmed when no answer comes back", async () => {
    const user = mount(none);
    await user.type(await screen.findByLabelText("Access token"), TOKEN);
    change = () => Promise.reject(new TypeError("offline"));
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Save not confirmed");
  });

  it("disconnects only after a confirmation", async () => {
    const user = mount(connected);
    change = () => ok(none);
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(changes()).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByLabelText("Access token")).toBeInTheDocument();
    expect(changes()).toEqual([[URL, "DELETE", undefined]]);
  });

  it("names the missing key and blocks a new token, but not Disconnect", async () => {
    mount({ ...none, secretsWritable: false });
    expect(await screen.findByLabelText("Access token")).toBeDisabled();
    expect(screen.getByRole("note")).toHaveTextContent("CHORUS_SECRETS_KEY is not set");
    cleanup();
    mount({ ...connected, secretsWritable: false, problem: "token_unreadable" });
    expect(await screen.findByRole("button", { name: "Disconnect" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Replace token" })).toBeDisabled();
    expect(within(screen.getByRole("listitem")).getByText("Needs attention")).toBeInTheDocument();
  });

  it("shows a token that is set on the server, without a way to change it", async () => {
    const onServer = { ...connected, envVar: "GIT_HOST_GITHUB_TOKEN", secretsWritable: false };
    mount(onServer);
    expect(await screen.findByText("octo")).toBeInTheDocument();
    expect(screen.getByText(/The token is set on the server with GIT_HOST_GITHUB_TOKEN\./)).toBeInTheDocument();
    expect(within(screen.getByRole("listitem")).getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Access token")).not.toBeInTheDocument();
    // The missing key doesn't matter for this token.
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    cleanup();
    mount({ ...onServer, account: null, lastOkAt: null, tokenExpiresAt: null });
    expect(within(await screen.findByRole("listitem")).getByText("Not checked yet")).toBeInTheDocument();
  });

  it.each(["en", "zh", "ja", "ko"] as const)("says in %s where to replace a rejected token of the server", async locale => {
    const { problems, setOnServer } = messages[locale].integrations.gitHosts;
    const filled = (text: string) => text.replaceAll("{name}", "GitHub").replaceAll("{variable}", "GIT_HOST_GITHUB_TOKEN");
    mount({ ...connected, envVar: "GIT_HOST_GITHUB_TOKEN", problem: "auth" }, locale);
    expect(await screen.findByRole("note")).toHaveTextContent(filled(problems.authOnServer));
    expect(screen.getByText(filled(setOnServer))).toBeInTheDocument();
  });

  it("offers to load again after a failure", async () => {
    const user = mount(none);
    authFetch.mockImplementationOnce(async () => fail(500, "INTERNAL_ERROR"));
    cleanup();
    authFetch.mockReset().mockImplementationOnce(async () => fail(500, "INTERNAL_ERROR")).mockImplementation(async () => ok(none));
    render(<NextIntlClientProvider locale="en" timeZone="UTC" messages={en}><GitHostSettings hosts={[{ id: "github", displayName: "GitHub" }]} /></NextIntlClientProvider>);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("Access token")).toBeInTheDocument();
  });

  it.each(["en", "zh", "ja", "ko"] as const)("has a text for every problem in %s", async locale => {
    const { problems } = messages[locale].integrations.gitHosts;
    for (const problem of ["auth", "rate_limited", "timeout", "upstream", "token_unreadable"] as const) {
      mount({ ...connected, problem }, locale);
      await waitFor(() => expect(screen.getByRole("note")).toHaveTextContent(problems[problem].replaceAll("{name}", "GitHub")));
      cleanup();
    }
  });
});

describe("a token that can't read the checks", () => {
  const card = () => within(within(screen.getByRole("listitem")).getByText("GitHub").closest<HTMLElement>("[data-slot=card]") ?? screen.getByRole("listitem"));

  it("names what is missing, what still works and how to add it, and the connection stays connected", async () => {
    mount({ ...connected, missingPermissions: ["actions", "commit_statuses"] });
    const note = within(await screen.findByRole("note"));
    expect(note.getByText(`${PRODUCT_NAME} can't read the checks`)).toBeInTheDocument();
    expect(note.getByText(/^The token lacks two permissions\. Everything else works/)).toBeInTheDocument();
    expect(note.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Actions: read. For the workflow runs of a commit.", "Commit statuses: read. For the statuses that other services set on a commit.",
    ]);
    expect(note.getByText(/^Add them to the token on GitHub\./)).toBeInTheDocument();
    expect(note.getByRole("link", { name: "How to add a permission" })).toHaveAttribute("href", "https://example.com/help");
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("Checks can't be read")).toBeInTheDocument();
  });

  it("names one missing permission, and an ID without a text as it is", async () => {
    mount({ ...connected, missingPermissions: ["actions"], permissionsHelpUrl: null });
    const note = within(await screen.findByRole("note"));
    expect(note.getByText(/^The token lacks one permission\./)).toBeInTheDocument();
    expect(note.getByText(/^Add it to the token on GitHub\./)).toBeInTheDocument();
    expect(note.queryByRole("link")).toBeNull();
    cleanup();
    mount({ ...connected, missingPermissions: ["deployments"] });
    expect(within(await screen.findByRole("note")).getByText("deployments")).toBeInTheDocument();
  });

  it("isn't mentioned while nothing is missing", async () => {
    mount(connected);
    expect(await screen.findByText("octo")).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
    expect(card().queryByText("Checks can't be read")).toBeNull();
  });

  it.each(["en", "zh", "ja", "ko"] as const)("has every text in %s", async (locale) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mount({ ...connected, missingPermissions: ["actions", "commit_statuses"] }, locale);
    const note = await screen.findByRole("note");
    const own = messages[locale].integrations.gitHosts;
    expect(note).toHaveTextContent(own.missing.title);
    expect(within(note).getByRole("link", { name: own.missing.help })).toBeInTheDocument();
    expect(screen.getByText(own.checksUnreadable)).toBeInTheDocument();
    expect(note.textContent).not.toMatch(/gitHosts\.|[{}<>]/);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
