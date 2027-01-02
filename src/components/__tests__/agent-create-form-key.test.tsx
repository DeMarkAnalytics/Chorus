// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/install-guide/AgentInstallGuide", () => ({ AgentInstallGuide: () => null }));
// jsdom has no ResizeObserver, which the permission checkboxes need.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

import { AgentCreateForm } from "../AgentCreateForm";

// A key is one word of 47 characters. A line can break inside it only when the page says so.
const KEY = "cho_Xk3fQvTz7LmB2hWc8RdNp5YsJ4uGa6eV1oKiHtUwZx9";

it("lets the new key wrap, so that Copy stays in a narrow window", async () => {
  const user = userEvent.setup();
  const create = vi.fn().mockResolvedValue({ success: true, key: KEY, agentUuid: "a", permissions: [] });
  render(<AgentCreateForm createAgentAndKey={create} ownerDesignPermissions={null} onAgentCreated={vi.fn()} onClose={vi.fn()} />);
  await user.type(screen.getByPlaceholderText("settings.namePlaceholder"), "Nova");
  await user.click(screen.getByRole("button", { name: "settings.createApiKey" }));

  const key = await screen.findByTestId("created-key");
  expect(key).toHaveTextContent(KEY);
  // The box may get narrower than the key, and the key breaks at any character.
  expect(key).toHaveClass("min-w-0", "flex-1", "break-all");
  // The button keeps its width beside it.
  expect(screen.getByRole("button", { name: "common.copy" })).toHaveClass("shrink-0");
});
