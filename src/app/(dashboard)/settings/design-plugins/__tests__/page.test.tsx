// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../messages/en.json";
import zh from "../../../../../../messages/zh.json";

const { authFetch, toastError } = vi.hoisted(() => ({ authFetch: vi.fn(), toastError: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: toastError, dismiss: vi.fn() } }));
import { createOpenPencilProvider } from "@/services/design-plugins/providers/openpencil";
import type { CredentialStatus } from "@/services/design-plugins/credential.service";
import DesignPluginsSettingsPage from "../page";

const MCP = "https://mcp.example.com/override";
const TYPED_JSON = '{"baseUrl":"https://typed.example/"}';
const hint = {
  serverName: "fake-design", transport: "http", url: MCP, auth: "bearer", credential: "design-credential",
  preconditions: ["The document must be open in a signed-in editor"],
  setup: { claudeCode: `claude mcp add --transport http fake-design '${MCP}' --header "Authorization: Bearer <YOUR_DESIGN_TOKEN>"`, codex: `codex mcp add fake-design --url '${MCP}'` },
  docsUrl: "https://fake-design.example/docs/mcp",
};
const none: CredentialStatus = { linked: false, scope: null, expiresAt: null, updatedAt: null };
const adminCredential: CredentialStatus = { linked: true, scope: "read", expiresAt: null, updatedAt: "2026-01-01T00:00:00.000Z" };

function ok(data: unknown) { return new Response(JSON.stringify({ success: true, data })); }
function providers(over: Record<string, unknown> = {}, provider: Record<string, unknown> = {}) {
  return { canConfigure: true, credentialStorage: true, providers: [{ id: "fake", displayName: "Fake design provider", enabled: true, config: { mcpUrl: MCP } as unknown, credential: none, connection: hint, ...provider }], ...over };
}
// `store` stands in for the provider's validateConfig: what the server stores for a config it is sent.
// `hold` keeps a PUT /api/design/config/[providerId] unanswered until it resolves.
function setup(data = providers(), { store = (config: unknown) => config, hold }: { store?: (config: unknown) => unknown; hold?: Promise<void> } = {}) {
  authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).startsWith("/api/design/config/")) {
      await hold;
      // Like the real route, keep what was sent and reply with the provider's settings as stored.
      const [provider] = data.providers;
      const body = JSON.parse(String(init?.body));
      if (body.enabled !== undefined) provider.enabled = body.enabled;
      if (body.config) provider.config = store(body.config);
      return ok({ providerId: provider.id, enabled: provider.enabled, config: provider.config, updatedAt: "2026-01-01T00:00:00.000Z" });
    }
    const [provider] = data.providers;
    if (url === `/api/design/credentials/${provider.id}`) {
      if (init?.method === "PUT") provider.credential = adminCredential;
      if (init?.method === "DELETE") provider.credential = none;
      return ok(provider.credential);
    }
    if (init?.method) return ok(none);
    if (String(url).endsWith("actors=all")) {
      const credentials = [{ ...adminCredential, actorType: "agent", actorUuid: "a1", actorName: "Builder" }];
      if (provider.credential.linked) {
        credentials.push({ ...adminCredential, actorType: "user", actorUuid: "u1", actorName: "Workspace admin" });
      }
      return ok({ credentials });
    }
    return ok(data);
  });
  return userEvent.setup();
}
const messages = { en, zh };
function mount(locale: keyof typeof messages = "en") {
  return render(<NextIntlClientProvider locale={locale} messages={messages[locale]}><DesignPluginsSettingsPage /></NextIntlClientProvider>);
}
const writes = () => authFetch.mock.calls.filter(([, init]) => init?.method);

beforeEach(() => {
  authFetch.mockReset();
  toastError.mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("design plugins settings page", () => {
  it("renders the fake provider in all three sections for a workspace admin", async () => {
    setup();
    mount();
    expect(await screen.findByRole("heading", { name: "Providers (workspace admin)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable Fake design provider" })).toBeInTheDocument();
    expect(screen.getByLabelText("MCP URL override (optional)")).toHaveValue(MCP);
    expect(await screen.findByText("Builder")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "My design tokens" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Connect your agent" })).toBeInTheDocument();
  });

  it("shows a clear needs-admin message instead of the admin controls for everyone else", async () => {
    setup(providers({ canConfigure: false }, { config: undefined }));
    mount();
    expect(await screen.findByRole("note")).toHaveTextContent("needs a workspace admin");
    expect(screen.queryByRole("heading", { name: "My design tokens" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("MCP URL override (optional)")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Disable/ })).not.toBeInTheDocument();
    expect(authFetch.mock.calls.map(([url]) => url)).toEqual(["/api/design/providers"]);
  });

  it("renders the connection hint with the mcpUrl override and copyable lines, without any token", async () => {
    setup();
    mount();
    const section = within((await screen.findByRole("heading", { name: "Connect your agent" })).closest("section")!);
    expect(section.getByText("MCP server: fake-design")).toBeInTheDocument();
    expect(section.getByTestId("setup-Claude Code")).toHaveTextContent(MCP);
    expect(section.getByTestId("setup-Claude Code")).toHaveTextContent("<YOUR_DESIGN_TOKEN>");
    expect(section.getByTestId("setup-Codex")).toHaveTextContent("codex mcp add");
    expect(section.getByRole("button", { name: "Copy Claude Code" })).toBeInTheDocument();
    expect(section.getByRole("link", { name: "Provider documentation" })).toHaveAttribute("href", hint.docsUrl);
  });

  it("saves a token, then clears the field and never renders it back", async () => {
    const user = setup();
    mount();
    const field = await screen.findByLabelText("Token");
    await user.type(field, "sk-secret-value");
    await user.click(screen.getByRole("button", { name: "Save token" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const [url, init] = writes()[0];
    expect(url).toBe("/api/design/credentials/fake");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ token: "sk-secret-value", scope: "read" });
    await waitFor(() => expect(screen.getByLabelText("Token")).toHaveValue(""));
    expect(document.body.textContent).not.toContain("sk-secret-value");
  });

  it("adds the admin's token to Linked tokens after saving it", async () => {
    const user = setup();
    mount();
    await screen.findByRole("button", { name: "Revoke Builder" });
    expect(screen.queryByRole("button", { name: "Revoke Workspace admin" })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Token"), "test-token");
    await user.click(screen.getByRole("button", { name: "Save token" }));

    expect(await screen.findByRole("button", { name: "Revoke Workspace admin" })).toBeInTheDocument();
  });

  it("keeps the last known Linked tokens and lets the admin retry a failed refresh", async () => {
    const user = setup();
    toastError.mockReturnValueOnce("retry-linked-tokens").mockReturnValueOnce("retry-linked-tokens-again");
    mount();
    const builder = await screen.findByRole("button", { name: "Revoke Builder" });
    const respond = authFetch.getMockImplementation()!;
    authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("actors=all")) return new Response(null, { status: 503 });
      return respond(url, init);
    });

    await user.type(screen.getByLabelText("Token"), "test-token");
    await user.click(screen.getByRole("button", { name: "Save token" }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Linked tokens", expect.objectContaining({
      duration: Infinity,
      action: expect.objectContaining({ label: "Retry" }),
    })));
    expect(builder).toBeInTheDocument();

    const firstRetry = toastError.mock.calls[0][1].action.onClick;
    firstRetry();
    firstRetry();
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));

    authFetch.mockImplementation(respond);
    const actorRequests = () => authFetch.mock.calls.filter(([url]) => String(url).endsWith("actors=all"));
    firstRetry();
    expect(actorRequests()).toHaveLength(3);
    toastError.mock.calls[1][1].action.onClick();
    expect(await screen.findByRole("button", { name: "Revoke Workspace admin" })).toBeInTheDocument();
    expect(actorRequests()).toHaveLength(4);
  });

  it("removes the admin's token from Linked tokens after revoking it in My design tokens", async () => {
    const user = setup(providers({}, { credential: adminCredential }));
    mount();
    const adminRow = await screen.findByRole("button", { name: "Revoke Workspace admin" });
    const tokens = screen.getByRole("region", { name: "My design tokens" });

    await user.click(within(tokens).getByRole("button", { name: "Revoke" }));

    await waitFor(() => expect(adminRow).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Revoke Builder" })).toBeInTheDocument();
  });

  it("shows the saved OpenPencil destination and includes it when storing the token", async () => {
    const baseUrl = "https://pencil.example/cloud";
    const user = setup(providers({}, { id: "openpencil", config: { baseUrl } }));
    mount();
    const field = await screen.findByLabelText("Token");
    expect(screen.getByText(baseUrl)).toBeInTheDocument();
    await user.type(field, "test-token");
    await user.click(screen.getByRole("button", { name: "Save token" }));
    expect(JSON.parse(writes()[0][1].body)).toMatchObject({ expectedBaseUrl: baseUrl });
  });

  it("keeps Revoke available for an expired token that reads as not linked", async () => {
    setup(providers({}, { credential: { linked: false, scope: "read", expiresAt: "2020-01-01T00:00:00.000Z", updatedAt: "2019-01-01T00:00:00.000Z" } }));
    mount();
    const section = within((await screen.findByRole("heading", { name: "My design tokens" })).closest("section")!);
    expect(await section.findByRole("button", { name: "Revoke" })).toBeInTheDocument();
    expect(section.getByText(/Not linked/)).toBeInTheDocument();
  });

  it("disables token saving with a message when credential storage is not configured", async () => {
    setup(providers({ credentialStorage: false }));
    mount();
    expect(await screen.findByText(/DESIGN_CREDENTIALS_KEY is not set/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save token" })).toBeDisabled();
  });

  it("revokes another actor's token from the admin section and saves config through the API", async () => {
    const user = setup();
    mount();
    await user.click(await screen.findByRole("button", { name: "Revoke Builder" }));
    await waitFor(() => expect(writes()[0][0]).toBe("/api/design/credentials/fake?actorType=agent&actorUuid=a1"));
    expect(writes()[0][1].method).toBe("DELETE");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(writes().at(-1)![0]).toBe("/api/design/config/fake"));
    expect(JSON.parse(writes().at(-1)![1].body)).toEqual({ config: { mcpUrl: MCP } });
  });

  it("shows the needs-admin message and keeps the row when a revoke is refused", async () => {
    const user = setup();
    mount();
    const revoke = await screen.findByRole("button", { name: "Revoke Builder" });
    authFetch.mockImplementationOnce(async () => new Response(JSON.stringify({ success: false, error: { code: "FORBIDDEN" } }), { status: 403 }));
    await user.click(revoke);
    expect(await screen.findByRole("alert")).toHaveTextContent("needs a workspace admin");
    expect(screen.getByText("Builder")).toBeInTheDocument();
  });

  it("shows the stored addresses after a save, without a reload, when the typed ones end in a slash", async () => {
    const workspaceId = "11111111-1111-4111-8111-111111111111";
    // The save replies with what the real provider stores for the config the page sent.
    // A deployment can restrict baseUrl through this variable; a developer's shell may have it set.
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_BASE_URL", undefined);
    const user = setup(providers({}, { id: "openpencil", config: { baseUrl: "https://old.example", workspaceId } }), { store: (config) => {
      const validation = createOpenPencilProvider().validateConfig(config);
      if (!validation.ok) throw new Error(validation.error);
      return validation.config;
    } });
    mount();
    const mcpUrl = await screen.findByLabelText("MCP URL override (optional)");
    const other = screen.getByLabelText("Other settings (JSON)");
    await user.type(mcpUrl, "https://pencil.example/cloud/mcp/");
    await user.clear(other);
    await user.click(other);
    await user.paste(JSON.stringify({ baseUrl: "https://pencil.example/cloud/", workspaceId }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() => expect(mcpUrl).toHaveValue("https://pencil.example/cloud/mcp"));
    expect(other).toHaveValue(JSON.stringify({ baseUrl: "https://pencil.example/cloud", workspaceId }, null, 2));
    expect(JSON.parse(writes()[0][1].body).config).toEqual({ baseUrl: "https://pencil.example/cloud/", workspaceId, mcpUrl: "https://pencil.example/cloud/mcp/" });
  });

  it("keeps text typed in the JSON box while the save runs, and shows the stored address in the field left alone", async () => {
    let reply!: () => void;
    const user = setup(providers(), { store: () => ({ mcpUrl: MCP }), hold: new Promise<void>((resolve) => { reply = resolve; }) });
    mount();
    const mcpUrl = await screen.findByLabelText("MCP URL override (optional)");
    const other = screen.getByLabelText("Other settings (JSON)");
    await user.type(mcpUrl, "/");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await user.click(other);
    await user.paste(TYPED_JSON);
    reply();

    await waitFor(() => expect(mcpUrl).toHaveValue(MCP));
    expect(other).toHaveValue(TYPED_JSON);
    expect(JSON.parse(writes()[0][1].body)).toEqual({ config: { mcpUrl: `${MCP}/` } });
  });

  it("keeps text typed in the MCP URL field while the save runs, and shows the stored JSON in the box left alone", async () => {
    let reply!: () => void;
    const user = setup(providers(), { store: () => ({ mcpUrl: MCP, baseUrl: "https://typed.example" }), hold: new Promise<void>((resolve) => { reply = resolve; }) });
    mount();
    const mcpUrl = await screen.findByLabelText("MCP URL override (optional)");
    const other = screen.getByLabelText("Other settings (JSON)");
    await user.click(other);
    await user.paste(TYPED_JSON);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await user.type(mcpUrl, "/more");
    reply();

    await waitFor(() => expect(other).toHaveValue(JSON.stringify({ baseUrl: "https://typed.example" }, null, 2)));
    expect(mcpUrl).toHaveValue(`${MCP}/more`);
  });

  it("keeps the typed text when the server refuses the save", async () => {
    const user = setup();
    mount();
    const mcpUrl = await screen.findByLabelText("MCP URL override (optional)");
    const other = screen.getByLabelText("Other settings (JSON)");
    await user.type(mcpUrl, "/typed/");
    await user.click(other);
    await user.paste(TYPED_JSON);
    authFetch.mockImplementationOnce(async () => new Response(JSON.stringify({ success: false, error: { code: "VALIDATION_ERROR", message: "unknown config key" } }), { status: 422 }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("unknown config key");
    expect(mcpUrl).toHaveValue(`${MCP}/typed/`);
    expect(other).toHaveValue(TYPED_JSON);
  });

  it("keeps unsaved text in both fields when the provider is turned off", async () => {
    const user = setup();
    mount();
    await user.type(await screen.findByLabelText("MCP URL override (optional)"), "/typed/");
    await user.click(screen.getByLabelText("Other settings (JSON)"));
    await user.paste(TYPED_JSON);
    await user.click(screen.getByRole("button", { name: "Disable Fake design provider" }));

    // The toggle's reply carries the stored config, and the provider list reloads with the provider off.
    expect(await screen.findByRole("button", { name: "Enable Fake design provider" })).toBeInTheDocument();
    expect(JSON.parse(writes()[0][1].body)).toEqual({ enabled: false });
    // Read the fields again, so a card that was mounted anew would show.
    expect(screen.getByLabelText("MCP URL override (optional)")).toHaveValue(`${MCP}/typed/`);
    expect(screen.getByLabelText("Other settings (JSON)")).toHaveValue(TYPED_JSON);
  });

  it("rejects invalid JSON locally and renders in Chinese", async () => {
    const user = setup();
    mount("zh");
    const other = await screen.findByLabelText("其他设置（JSON）");
    await user.click(other);
    await user.paste("[1]");
    await user.click(screen.getByRole("button", { name: "保存设置" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("其他设置必须是 JSON 对象");
    expect(writes()).toHaveLength(0);
  });
});
