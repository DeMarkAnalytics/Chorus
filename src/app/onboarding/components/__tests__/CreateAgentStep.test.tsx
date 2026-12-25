// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ createAgentAndKeyAction: vi.fn(), getOwnDesignPermissionsAction: vi.fn() }));
vi.mock("@/app/(dashboard)/settings/actions", () => actions);
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/AgentCreateForm", () => ({
  AgentCreateForm: ({ ownerDesignPermissions, onAgentCreated }: {
    ownerDesignPermissions: string[];
    onAgentCreated: (agent: object, apiKey: string) => void;
  }) => (
    <button
      data-design={ownerDesignPermissions.join()}
      onClick={() => onAgentCreated({ uuid: "a", name: "A", roles: [], permissions: ["task:read", "design:admin"] }, "key")}
    >
      create
    </button>
  ),
}));

import { CreateAgentStep } from "../CreateAgentStep";

it.each([
  { own: ["design:read"], usable: ["task:read", "design:read"] },
  { own: ["design:read", "design:write"], usable: ["task:read", "design:read", "design:write"] },
  { own: ["design:read", "design:write", "design:admin"], usable: ["task:read", "design:read", "design:write", "design:admin"] },
])("passes on the permissions the new agent can use when its owner has $own", async ({ own, usable }) => {
  actions.getOwnDesignPermissionsAction.mockResolvedValue(own);
  const created = vi.fn();
  render(<CreateAgentStep onNext={vi.fn()} onAgentCreated={created} />);
  const button = screen.getByRole("button", { name: "create" });
  await waitFor(() => expect(button.dataset.design).toBe(own.join()));
  await userEvent.click(button);
  expect([...created.mock.calls[0][0].permissions].sort()).toEqual([...usable].sort());
});
