// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ createAgentAndKeyAction: vi.fn(), getOwnDesignPermissionsAction: vi.fn() }));
vi.mock("@/app/(dashboard)/settings/actions", () => actions);
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
// jsdom has no ResizeObserver, which the permission checkboxes need.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

import { CreateAgentStep } from "../CreateAgentStep";

it("passes on the permissions the server says the new agent can use", async () => {
  const user = userEvent.setup();
  const permissions = ["task:read", "design:read", "design:write"];
  actions.getOwnDesignPermissionsAction.mockResolvedValue(["design:read"]);
  actions.createAgentAndKeyAction.mockResolvedValue({ success: true, key: "key", agentUuid: "a", permissions });
  const created = vi.fn();
  render(<CreateAgentStep onNext={vi.fn()} onAgentCreated={created} />);
  await waitFor(() => expect(screen.getByRole("grid")).toHaveAccessibleDescription("agent.permissions.ownerLimit.viewOnly"));
  await user.type(screen.getByPlaceholderText("settings.namePlaceholder"), "A");
  await user.click(screen.getByRole("button", { name: "submit" }));
  await waitFor(() => expect(created).toHaveBeenCalledWith(expect.objectContaining({ uuid: "a", permissions }), "key"));
});

it("shows the designer's limit only after their design permissions load", async () => {
  let finishLookup!: (permissions: string[]) => void;
  actions.getOwnDesignPermissionsAction.mockReturnValue(new Promise<string[]>((resolve) => {
    finishLookup = resolve;
  }));
  render(<CreateAgentStep onNext={vi.fn()} onAgentCreated={vi.fn()} />);

  expect(screen.getByRole("grid")).not.toHaveAccessibleDescription();
  finishLookup(["design:read", "design:write"]);
  await waitFor(() => expect(screen.getByRole("grid")).toHaveAccessibleDescription("agent.permissions.ownerLimit.designWrite"));
});
