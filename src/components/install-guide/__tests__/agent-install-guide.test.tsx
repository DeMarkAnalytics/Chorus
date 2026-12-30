// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { cleanup, render as renderPlain, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "@/lib/brand";
import { FORK_CLI_INSTALL_COMMAND } from "@/lib/fork-release";
import { PRODUCT_NAME_MARKER, withProductName } from "@/i18n/product-name";
import publishing from "../../../../config/publishing.json";
import en from "../../../../messages/en.json";
import ja from "../../../../messages/ja.json";
import ko from "../../../../messages/ko.json";
import zh from "../../../../messages/zh.json";

/** Matches a code block that installs the fork's CLI and then runs `next` (newlines collapse to spaces). */
const installThen = (next: string) =>
  new RegExp(`${FORK_CLI_INSTALL_COMMAND} ${next}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

vi.mock("../CodeBlock", () => ({
  CodeBlock: ({ code, language }: { code: string; language?: string }) => (
    <pre data-language={language}>{code}</pre>
  ),
}));

import { AgentInstallGuide } from "../AgentInstallGuide";

const LOCALES = { en, ja, ko, zh };

const render = (guide: React.ReactElement, locale: keyof typeof LOCALES = "en") => renderPlain(
  <NextIntlClientProvider locale={locale} messages={withProductName(LOCALES[locale])} timeZone="UTC" onError={(error) => { throw error; }}>
    {guide}
  </NextIntlClientProvider>,
);

/** The hint whose whole text matches, also when parts of it are in the code font. */
const hint = (text: RegExp) => screen.getByText((_, element) => element?.tagName === "P" && text.test(element.textContent ?? ""));

const TAB_NAMES = [
  "Claude Code",
  "Codex",
  "TRAE CLI",
  "Kiro",
  "Antigravity CLI",
  "Pi",
  "DeepSeek Harness",
  "OpenCode",
  "OpenClaw",
  "Hermes",
  "Other Agents",
];

describe("AgentInstallGuide dsh onboarding", () => {
  it("renders eleven ordered, non-shrinking tabs in a horizontally scrollable row", () => {
    const { container } = render(<AgentInstallGuide apiKey={null} />);
    const tabList = container.querySelector<HTMLElement>('[data-slot="tabs-list"]');

    expect(tabList).toBeTruthy();
    expect(tabList?.className).toContain("overflow-x-auto");
    expect(tabList?.className).toContain("justify-start");

    const tabs = within(tabList!).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(TAB_NAMES);
    for (const tab of tabs) expect(tab.className).toContain("shrink-0");
  });

  it("shows the complete dsh setup flow with a live key", async () => {
    const user = userEvent.setup();
    render(<AgentInstallGuide apiKey="cho_live_test_key" />);

    await user.click(screen.getByRole("tab", { name: "DeepSeek Harness" }));

    expect(screen.getByText("Step 1: Set environment variables")).toBeTruthy();
    expect(screen.getByText(`Step 2: Add the ${PRODUCT_NAME} bundle`)).toBeTruthy();
    expect(screen.getByText("Step 3: Store credentials")).toBeTruthy();
    expect(screen.getByText("Step 4: Launch and verify")).toBeTruthy();
    expect(screen.getByText(/export CHORUS_API_KEY="cho_live_test_key"/)).toBeTruthy();
    expect(
      screen.getByText("dsh plugin --profile <name> add @chorus-aidlc/chorus-dsh -w"),
    ).toBeTruthy();
    expect(screen.getByText(/dsh --profile <name>.*"check in to chorus"/i)).toBeTruthy();
    expect(screen.getByText(/dsh 0\.1\.0-rc\.7 and pnpm/i)).toBeTruthy();
    // Credentials + bundle are now provisioned by installing the CLI globally
    // (the fork's release tarball) then `chorus agents add` — no npx. The retired curl bootstrap
    // (dsh-credentials.sh) and the removed server installer stay gone.
    expect(
      screen.getByText(installThen("chorus agents add --agents dsh")),
    ).toBeTruthy();
    expect(screen.queryByText(/@chorus-aidlc\/chorus(?!-)/)).toBeNull();
    expect(
      screen.getByText(/chorus agents add --agents dsh --dsh-profile <name>/),
    ).toBeTruthy();
    expect(screen.queryByText(/npx @chorus-aidlc\/chorus agents add/)).toBeNull();
    expect(screen.queryByText(/dsh-credentials\.sh/)).toBeNull();
    expect(screen.queryByText(/curl -fsSL/)).toBeNull();
    expect(screen.queryByText(/install-dsh\.sh/)).toBeNull();
  });

  it("uses npm install + chorus agents add as the sole Claude Code command (no redundant /plugin flow — chorus agents add already runs it)", () => {
    render(<AgentInstallGuide apiKey="cho_live_test_key" />);

    // claude-code is the default tab — no click needed.
    expect(screen.getByText("Step 2: Run chorus agents add")).toBeTruthy();
    expect(
      screen.getByText(installThen("chorus agents add --agents claude")),
    ).toBeTruthy();
    expect(screen.queryByText(/@chorus-aidlc\/chorus(?!-)/)).toBeNull();
    expect(screen.getByText(/chorus agents add --agents claude/)).toBeTruthy();
    // The retired `chorus init` command name must not appear anywhere.
    expect(screen.queryByText(/chorus init/)).toBeNull();

    // Claude Code has NO Step 3: no manual export-profile step and no separate
    // writes-section. The settings.json write is stated concisely in the Step 2 tip.
    expect(hint(/writes CHORUS_URL, CHORUS_API_KEY and CHORUS_AGENT_PROFILE into ~\/\.claude\/settings\.json/)).toBeTruthy();
    expect(
      screen.queryByText(`Step 3 (optional): Set the default agent for the ${PRODUCT_NAME} CLI`),
    ).toBeNull();
    expect(screen.queryByText(/export CHORUS_AGENT_PROFILE="<agent-uuid>"/)).toBeNull();
    expect(
      screen.queryByText("What chorus agents add writes (no manual export needed)"),
    ).toBeNull();

    // The manual `/plugin marketplace add` + `/plugin install` flow is NOT shown:
    // `chorus agents add --agents claude` already runs those `claude plugin` commands
    // under the hood (see installClaude in cli/init/install-methods.mjs), so
    // surfacing them separately would be redundant.
    expect(screen.queryByText("Or, inside Claude Code")).toBeNull();
    expect(
      screen.queryByText(/\/plugin marketplace add Chorus-AIDLC\/chorus/),
    ).toBeNull();
    expect(screen.queryByText(/\/plugin install chorus@chorus-plugins/)).toBeNull();
    expect(screen.queryByText(/npx @chorus-aidlc\/chorus agents add/)).toBeNull();
  });

  it("renders the Pi tab with an unpinned CLI install and `chorus agents add --agents pi`", async () => {
    const user = userEvent.setup();
    render(<AgentInstallGuide apiKey="cho_live_test_key" />);

    await user.click(screen.getByRole("tab", { name: "Pi" }));

    // The command appears in both the code block and the step-2 tip; assert it renders.
    expect(
      screen.getAllByText(/chorus agents add --agents pi/).length,
    ).toBeGreaterThan(0);
    // The code block installs the fork's CLI tarball. The mocked CodeBlock collapses the newline to a space, so the whole
    // command reads on one line (unique to the <pre>, since the tip has no "npm install").
    expect(
      screen.getByText(
        installThen("chorus agents add --agents pi"),
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(/npm install -g @chorus-aidlc\/chorus/),
    ).toBeNull();
    // Pi is a wakeable/multi-agent backend, so it also shows the optional profile step.
    expect(
      screen.getByText(`Step 3 (optional): Set the default agent for the ${PRODUCT_NAME} CLI`),
    ).toBeTruthy();
  });

  it("uses the fork's release tarball + `chorus agents add` (never upstream's npm package) on every agent init tab", async () => {
    const user = userEvent.setup();
    render(<AgentInstallGuide apiKey={null} />);

    const initTabs = [
      { tab: "Claude Code", init: /chorus agents add --agents claude/ },
      { tab: "Codex", init: /chorus agents add --agents codex/ },
      { tab: "TRAE CLI", init: /chorus agents add --agents trae/ },
      { tab: "Kiro", init: /chorus agents add --agents kiro/ },
      { tab: "DeepSeek Harness", init: /chorus agents add --agents dsh/ },
      { tab: "OpenCode", init: /chorus agents add --agents opencode/ },
    ];

    for (const { tab, init } of initTabs) {
      await user.click(screen.getByRole("tab", { name: tab }));
      expect(
        screen.getByText(installThen("chorus agents add")),
      ).toBeTruthy();
      expect(screen.queryByText(/@chorus-aidlc\/chorus(?!-)/)).toBeNull();
      expect(screen.getByText(init)).toBeTruthy();
      expect(screen.queryByText(/npx @chorus-aidlc\/chorus agents add/)).toBeNull();
    }
  });

  it("removes the manual default-agent step from Codex only", async () => {
    const user = userEvent.setup();
    render(<AgentInstallGuide apiKey={null} />);

    const PROFILE_TITLE = `Step 3 (optional): Set the default agent for the ${PRODUCT_NAME} CLI`;

    await user.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.queryByText(PROFILE_TITLE)).toBeNull();
    expect(screen.queryByText(/export CHORUS_AGENT_PROFILE="<agent-uuid>"/)).toBeNull();

    for (const tab of ["Kiro", "OpenCode"]) {
      await user.click(screen.getByRole("tab", { name: tab }));
      expect(screen.getByText(PROFILE_TITLE)).toBeTruthy();
      expect(screen.getByText(/export CHORUS_AGENT_PROFILE="<agent-uuid>"/)).toBeTruthy();
    }
  });

  it("renders the Hermes tab: install Hermes, chorus agents add --agents hermes, then configure and start the gateway", async () => {
    const user = userEvent.setup();
    const { container } = render(<AgentInstallGuide apiKey="cho_live_test_key" />);

    await user.click(screen.getByRole("tab", { name: "Hermes" }));

    expect(screen.getByText("Step 1: Install Hermes Agent")).toBeTruthy();
    expect(screen.getByText("Step 2: Run chorus agents add")).toBeTruthy();
    expect(screen.getByText("Step 3: Start the gateway")).toBeTruthy();

    const link = screen.getByRole("link", { name: "Hermes installation guide" });
    expect(link.getAttribute("href")).toBe(
      "https://hermes-agent.nousresearch.com/docs/getting-started/installation",
    );
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.getByText("hermes --version")).toBeTruthy();

    expect(screen.getByText(/export CHORUS_API_KEY="cho_live_test_key"/)).toBeTruthy();
    expect(
      screen.getByText(installThen("cd /path/to/your/repo chorus agents add --agents hermes")),
    ).toBeTruthy();

    // Step 3 = the hermesFollowUpChecklist in cli/init/install-methods.mjs.
    const gateway = Array.from(container.querySelectorAll("pre")).find((pre) =>
      pre.textContent?.includes("hermes gateway install"),
    );
    expect(gateway).toBeTruthy();
    const script = gateway!.textContent ?? "";
    // chorus agents add writes terminal.cwd + approval routing, so only the gateway commands remain.
    expect(script).toBe("hermes gateway install\nhermes gateway start");
    // chorus agents add writes ~/.hermes/.env itself, so the gateway script neither
    // echoes the key nor edits the dotenv by hand.
    expect(script).not.toContain("cho_live_test_key");
    expect(script).not.toContain("~/.hermes/.env");
    expect(hint(/writes CHORUS_URL and CHORUS_API_KEY into ~\/\.hermes\/\.env \(mode 0600\)/)).toBeTruthy();

    expect(hint(/--ref accepts only a full 40-character SHA/)).toBeTruthy();
    expect(hint(/approvals\.mode manual, so every flagged command reaches you/)).toBeTruthy();
    // Hermes is scheduled through its own gateway, not the Chorus CLI daemon profile.
    expect(
      screen.queryByText(`Step 3 (optional): Set the default agent for the ${PRODUCT_NAME} CLI`),
    ).toBeNull();
  });

  it("renders the TRAE CLI tab: env, chorus agents add --agents trae, hook trust, and the daemon command", async () => {
    const user = userEvent.setup();
    render(<AgentInstallGuide apiKey="cho_live_test_key" />);

    await user.click(screen.getByRole("tab", { name: "TRAE CLI" }));

    expect(screen.getByText("Step 1: Set environment variables")).toBeTruthy();
    expect(screen.getByText("Step 2: Run chorus agents add")).toBeTruthy();
    expect(screen.getByText(`Step 3: Trust the ${PRODUCT_NAME} hooks`)).toBeTruthy();
    expect(screen.getByText("Step 4 (optional): Let the daemon wake TRAE CLI")).toBeTruthy();
    expect(screen.getByText(/export CHORUS_API_KEY="cho_live_test_key"/)).toBeTruthy();
    expect(
      screen.getByText(installThen("chorus agents add --agents trae")),
    ).toBeTruthy();
    expect(screen.getByText("chorus daemon --agent trae")).toBeTruthy();
    expect(screen.getByText(/traecli 0\.209\.1 or later/)).toBeTruthy();
    expect(screen.getByText(/~\/\.trae\/\.env overrides the credentials/)).toBeTruthy();
    // .env carries the profile, so (like Codex) no manual default-agent step.
    expect(
      screen.queryByText(`Step 3 (optional): Set the default agent for the ${PRODUCT_NAME} CLI`),
    ).toBeNull();
  });

  it("renders the Antigravity CLI tab: install agy, configure a model, chorus agents add --agents agy, then the daemon", async () => {
    const user = userEvent.setup();
    render(<AgentInstallGuide apiKey="cho_live_test_key" />);

    await user.click(screen.getByRole("tab", { name: "Antigravity CLI" }));

    expect(screen.getByText("Step 1: Install the Antigravity CLI")).toBeTruthy();
    expect(screen.getByText("Step 2: Configure a model")).toBeTruthy();
    expect(screen.getByText("Step 3: Run chorus agents add")).toBeTruthy();
    expect(screen.getByText("Step 4 (optional): Let the daemon wake agy")).toBeTruthy();
    expect(screen.getByText(/curl -fsSL https:\/\/antigravity\.google\/cli\/install\.sh \| bash/)).toBeTruthy();
    expect(screen.getByText(/agy 1\.5\.25/)).toBeTruthy();

    const link = screen.getByRole("link", { name: /CONNECT_AGY\.md/ });
    expect(link.getAttribute("href")).toBe(
      `https://github.com/${publishing.repository}/blob/${publishing.defaultBranch}/docs/CONNECT_AGY.md`,
    );
    expect(link.getAttribute("rel")).toContain("noopener");

    expect(screen.getByText(/export CHORUS_API_KEY="cho_live_test_key"/)).toBeTruthy();
    expect(
      screen.getByText(installThen("chorus agents add --agents agy")),
    ).toBeTruthy();
    expect(hint(/mcp_config\.json, which the installer sets to mode 0600/)).toBeTruthy();
    expect(screen.getByText("chorus daemon --agent agy")).toBeTruthy();
  });

  it("uses the API-key placeholder when no live key is available", async () => {
    const user = userEvent.setup();
    render(<AgentInstallGuide apiKey={null} />);

    await user.click(screen.getByRole("tab", { name: "DeepSeek Harness" }));

    expect(screen.getByText(/export CHORUS_API_KEY="<YOUR_API_KEY>"/)).toBeTruthy();
  });

  // The provider of these tests throws on a tag or a value that the guide does not fill in.
  it.each(Object.keys(LOCALES) as (keyof typeof LOCALES)[])("shows every tab in %s with the product name, and commands in the code font", async (locale) => {
    const user = userEvent.setup();
    const { container } = render(<AgentInstallGuide apiKey={null} />, locale);
    const inCode = new Set<string>();
    let hints = "";
    for (const tab of screen.getAllByRole("tab")) {
      await user.click(tab);
      for (const element of container.querySelectorAll("p code")) inCode.add(element.textContent ?? "");
      hints += [...container.querySelectorAll("p, h3")].map((element) => element.textContent).join("\n");
    }
    cleanup();

    expect(hints).toContain(PRODUCT_NAME);
    expect(hints).not.toContain(PRODUCT_NAME_MARKER);
    expect(hints).not.toMatch(/<\/?code>/);
    expect([...inCode]).toEqual(expect.arrayContaining([
      "chorus agents add", "chorus agents add --agents agy", "chorus agents add --agents hermes", "chorus", "chorus-mcp",
      "chorus@chorus-plugins", "opencode-chorus", "CHORUS_URL", "CHORUS_API_KEY", "CHORUS_AGENT_PROFILE",
      "~/.claude/settings.json", "~/.codex/.env", "~/.chorus/daemon.json", "--dsh-profile <name>",
    ]));
  });

  it("has a tag only in the hints that the guide reads with t.rich, in every language", () => {
    const guide = readFileSync(join(__dirname, "../AgentInstallGuide.tsx"), "utf8");
    const rich = [...guide.matchAll(/t\.rich\("install\.([\w.]+)"/g)].map(([, key]) => key).sort();
    const tagged = (node: unknown, path: string): string[] => typeof node === "string"
      ? (/<\/?[a-zA-Z]/.test(node) ? [path] : [])
      : Object.entries(node ?? {}).flatMap(([key, value]) => tagged(value, path ? `${path}.${key}` : key));
    expect(rich).toHaveLength(10);
    for (const messages of Object.values(LOCALES)) expect(tagged(messages.onboarding.install, "").sort()).toEqual(rich);
  });

  it("puts only the names that a client or a shell knows in the code font", () => {
    const marked = (node: unknown): string[] => typeof node === "string"
      ? [...node.matchAll(/<code>(.*?)<\/code>/g)].map(([, text]) => text)
      : Object.values(node ?? {}).flatMap(marked);
    const expected = [...new Set(marked(en.onboarding.install))];
    for (const messages of [ja, ko, zh]) {
      const found = marked(messages.onboarding.install);
      expect(found).toEqual(expect.arrayContaining(expected));
      // A sentence may repeat a file without its folder.
      expect(found.filter((text) => !expected.some((name) => name === text || name.endsWith(`/${text}`)))).toEqual([]);
    }
  });

  it("gives other agents a prompt with the product name and the tool names of today", async () => {
    render(<AgentInstallGuide apiKey={null} />);
    await userEvent.setup().click(screen.getByRole("tab", { name: "Other Agents" }));
    const prompt = screen.getByText(/^Please install and configure/).textContent;
    expect(prompt).toContain(`configure the ${PRODUCT_NAME} AI-DLC collaboration platform.`);
    expect(prompt).toContain(`${PRODUCT_NAME} URL: ${window.location.origin}`);
    expect(prompt).toContain("/skill/chorus/SKILL.md");
    expect(prompt).toContain("chorus_checkin()");
  });
});
