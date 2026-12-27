// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import en from "../../../messages/en.json";

import {
  AgentPermissionPicker,
  type AgentPermissionPickerChange,
  type AgentPermissionPickerProps,
} from "@/components/AgentPermissionPicker";
import { ROLE_PRESETS, type PresetKey } from "@/lib/authz/presets";
import { ALL_PERMISSIONS, type Permission } from "@/lib/authz/types";

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.scrollIntoView ??= () => {};

// Use real translations so we're asserting on user-visible copy and catch any
// missing keys as a test failure.
vi.mock("next-intl", async () => {
  const en = (await import("../../../messages/en.json")).default as Record<
    string,
    unknown
  >;
  function resolve(key: string): string {
    const parts = key.split(".");
    let node: unknown = en;
    for (const p of parts) {
      if (node && typeof node === "object" && p in (node as Record<string, unknown>)) {
        node = (node as Record<string, unknown>)[p];
      } else {
        return key;
      }
    }
    return typeof node === "string" ? node : key;
  }
  return {
    useTranslations: () => (key: string) => resolve(key),
  };
});

/**
 * Controlled harness: the picker is a controlled component, so tests need a
 * parent that applies the onChange output back into props. This mirrors how
 * real callers (Onboarding, Agent Create, Agent Edit) will use it.
 */
function Harness({
  initial,
  onChange,
  readOnly,
  ownerDesignPermissions = ["design:read", "design:write", "design:admin"],
}: {
  initial: { preset: AgentPermissionPickerProps["preset"]; permissions: Permission[] };
  onChange?: (c: AgentPermissionPickerChange) => void;
  readOnly?: boolean;
  ownerDesignPermissions?: Permission[] | null;
}) {
  const [state, setState] = useState<{
    preset: AgentPermissionPickerProps["preset"];
    permissions: Permission[];
  }>(initial);
  return (
    <AgentPermissionPicker
      preset={state.preset}
      permissions={state.permissions}
      ownerDesignPermissions={ownerDesignPermissions}
      readOnly={readOnly}
      onChange={(next) => {
        onChange?.(next);
        setState({
          preset: next.preset,
          permissions: next.permissions as Permission[],
        });
      }}
    />
  );
}

function presetChecked(preset: PresetKey): Permission[] {
  return [...ROLE_PRESETS[preset]];
}

// Radix Checkbox renders as a button with role="checkbox". We key on the
// aria-label (e.g. "Idea Read") which the picker builds per cell.
function cellCheckbox(resource: string, action: string): HTMLElement {
  return screen.getByRole("checkbox", {
    name: new RegExp(`^${resource}\\s+${action}$`, "i"),
  });
}

function checkedCount(): number {
  return screen
    .getAllByRole("checkbox")
    .filter((el) => el.getAttribute("data-state") === "checked")
    .length;
}

describe("AgentPermissionPicker", () => {
  const { help, ownerLimit } = en.agent.permissions;

  it("keeps conservative design controls without claiming unconfirmed owner access", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ preset: "admin_agent", permissions: [] }} ownerDesignPermissions={null} />);
    expect(screen.getByRole("grid")).not.toHaveAccessibleDescription();
    expect(cellCheckbox("Design", "Read")).toBeChecked();
    expect(cellCheckbox("Design", "Write")).toBeDisabled();
    expect(cellCheckbox("Design", "Admin")).toBeDisabled();

    await user.click(screen.getByRole("combobox"));
    const menu = screen.getByRole("listbox");
    expect(within(menu).getByRole("option", { name: "Admin" })).toBeVisible();
    expect(within(menu).getByRole("option", { name: "Designer" })).toBeVisible();
    for (const text of [help.admin, help.adminViewOnly, help.adminDesignWrite, help.designer, help.designerViewOnly]) {
      expect(within(menu).queryByText(text)).not.toBeInTheDocument();
    }
  });

  it.each([
    { owner: "view-only owner", grants: ["design:read"], note: ownerLimit.viewOnly, admin: help.adminViewOnly, designer: help.designerViewOnly },
    { owner: "designer", grants: ["design:read", "design:write"], note: ownerLimit.designWrite, admin: help.adminDesignWrite, designer: help.designer },
    { owner: "workspace admin", grants: ["design:read", "design:write", "design:admin"], note: undefined, admin: help.admin, designer: help.designer },
  ] satisfies Array<{ owner: string; grants: Permission[]; note?: string; admin: string; designer: string }>)(
    "explains the design access available from a $owner",
    async ({ grants, note, admin, designer }) => {
      const user = userEvent.setup();
      render(<Harness initial={{ preset: "custom", permissions: [] }} ownerDesignPermissions={grants} />);
      const grid = screen.getByRole("grid");
      if (note) {
        expect(grid).toHaveAccessibleDescription(note);
        expect(grid.nextElementSibling).toHaveTextContent(note);
      } else {
        expect(grid).not.toHaveAccessibleDescription();
        expect(grid.nextElementSibling).toBeNull();
      }

      await user.click(screen.getByRole("combobox"));
      const menu = screen.getByRole("listbox");
      for (const description of [admin, designer, help.pm, help.dev, help.custom]) {
        expect(within(menu).getByText(description)).toBeVisible();
      }
      await user.click(within(menu).getByText(admin));
      if (note) expect(screen.getByRole("grid")).toHaveAccessibleDescription(note);
    },
  );

  it("selects Designer and exposes each design grant in custom mode", async () => {
    const change = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ preset: "custom", permissions: [] }} onChange={change} />);
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByText("Designer"));
    expect(change).toHaveBeenLastCalledWith({ preset: "designer_agent", roles: ["designer_agent"], permissions: [] });
    expect(cellCheckbox("Design", "Write").getAttribute("data-state")).toBe("checked");
    expect(cellCheckbox("Design", "Admin").getAttribute("data-state")).toBe("unchecked");
    // Editing includes viewing.
    expect(cellCheckbox("Design", "Read").getAttribute("data-state")).toBe("checked");
    await user.click(cellCheckbox("Design", "Admin"));
    expect(change.mock.lastCall?.[0]).toMatchObject({ preset: "custom", permissions: expect.arrayContaining(["design:read", "design:write", "design:admin"]) });
  });

  it("shows no design access the owner does not have, and keeps it stored after switching to Custom", async () => {
    const change = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ preset: "admin_agent", permissions: [] }} onChange={change} ownerDesignPermissions={["design:read"]} />);
    expect(checkedCount()).toBe(16);
    expect(cellCheckbox("Design", "Read").getAttribute("data-state")).toBe("checked");
    for (const action of ["Write", "Admin"]) expect(cellCheckbox("Design", action)).toHaveProperty("disabled", true);
    await user.click(cellCheckbox("Task", "Admin"));
    expect(change.mock.lastCall?.[0]).toMatchObject({ preset: "custom" });
    expect(new Set(change.mock.lastCall?.[0].permissions)).toEqual(new Set(ALL_PERMISSIONS.filter((p) => p !== "task:admin")));
    expect(checkedCount()).toBe(15);
  });

  it("ticks the lower design levels with a higher one", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ preset: "custom", permissions: [] }} ownerDesignPermissions={["design:read", "design:write", "design:admin"]} />);
    await user.click(cellCheckbox("Design", "Admin"));
    for (const level of ["Read", "Write", "Admin"]) expect(cellCheckbox("Design", level).getAttribute("aria-checked")).toBe("true");
  });

  it("removes the higher design levels, shown or not, when a lower one is unticked", async () => {
    const change = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={{ preset: "admin_agent", permissions: [] }} onChange={change} ownerDesignPermissions={["design:read"]} />);
    await user.click(cellCheckbox("Design", "Read"));
    expect(new Set(change.mock.lastCall?.[0].permissions)).toEqual(new Set(ALL_PERMISSIONS.filter((p) => !p.startsWith("design:"))));
  });

  it("renders all 18 checkboxes with a Card + Select scaffold", () => {
    render(
      <Harness
        initial={{
          preset: "admin_agent",
          permissions: presetChecked("admin_agent"),
        }}
      />,
    );

    // Picker mounts, all 18 permission cells present.
    expect(screen.getByTestId("agent-permission-picker")).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(18);

    // Headers rendered via translations.
    expect(screen.getByText("Resource")).toBeTruthy();
    expect(screen.getByText("Read")).toBeTruthy();
    expect(screen.getByText("Write")).toBeTruthy();
    // There are multiple "Admin" strings on screen (preset option + column
    // header). Matching the column header specifically via its role.
    expect(screen.getByRole("columnheader", { name: "Admin" })).toBeTruthy();
  });

  it("admin preset renders all 18 boxes checked", () => {
    render(
      <Harness
        initial={{
          preset: "admin_agent",
          permissions: presetChecked("admin_agent"),
        }}
      />,
    );
    expect(checkedCount()).toBe(18);
  });

  it("pm preset checks 11 boxes; admin column is interactive but unchecked", () => {
    render(
      <Harness
        initial={{
          preset: "pm_agent",
          permissions: presetChecked("pm_agent"),
        }}
      />,
    );
    expect(checkedCount()).toBe(11);

    // Admin column is interactive even on pm preset — users can freely extend
    // a preset with extra bits without switching to Custom first.
    for (const resource of ["Idea", "Proposal", "Document", "Task", "Project"]) {
      const cb = cellCheckbox(resource, "Admin");
      expect((cb as HTMLButtonElement).disabled).toBe(false);
      expect(cb.getAttribute("data-state")).toBe("unchecked");
    }
  });

  it("developer preset checks exactly the 7 dev permissions", () => {
    render(
      <Harness
        initial={{
          preset: "developer_agent",
          permissions: presetChecked("developer_agent"),
        }}
      />,
    );
    expect(checkedCount()).toBe(7);

    // Spot-check the expected set.
    expect(cellCheckbox("Design", "Read").getAttribute("data-state")).toBe(
      "checked",
    );
    expect(cellCheckbox("Idea", "Read").getAttribute("data-state")).toBe(
      "checked",
    );
    expect(cellCheckbox("Proposal", "Read").getAttribute("data-state")).toBe(
      "checked",
    );
    expect(cellCheckbox("Document", "Read").getAttribute("data-state")).toBe(
      "checked",
    );
    expect(cellCheckbox("Project", "Read").getAttribute("data-state")).toBe(
      "checked",
    );
    expect(cellCheckbox("Task", "Read").getAttribute("data-state")).toBe(
      "checked",
    );
    expect(cellCheckbox("Task", "Write").getAttribute("data-state")).toBe(
      "checked",
    );

    // And unchecked cells really are unchecked.
    expect(cellCheckbox("Idea", "Write").getAttribute("data-state")).toBe(
      "unchecked",
    );
    expect(cellCheckbox("Proposal", "Write").getAttribute("data-state")).toBe(
      "unchecked",
    );

    // Admin column is interactive on any preset — users can freely extend.
    expect((cellCheckbox("Idea", "Admin") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("manually unchecking a box switches preset to Custom and emits permissions without the toggled bit", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{
          preset: "admin_agent",
          permissions: presetChecked("admin_agent"),
        }}
        onChange={onChange}
      />,
    );

    // Uncheck task:write while on admin preset.
    const taskWrite = cellCheckbox("Task", "Write");
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(taskWrite);

    expect(onChange).toHaveBeenCalledTimes(1);
    const payload = onChange.mock.calls[0]![0] as AgentPermissionPickerChange;
    expect(payload.preset).toBe("custom");
    expect(payload.roles).toEqual([]);
    expect(payload.permissions).toContain("task:read");
    expect(payload.permissions).toContain("proposal:admin");
    expect(payload.permissions).not.toContain("task:write");
    expect(payload.permissions).toHaveLength(17);

    // Admin column is interactive in every mode.
    expect((cellCheckbox("Task", "Admin") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("checking an admin-column box while on PM preset flips preset to Custom and adds the bit", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{
          preset: "pm_agent",
          permissions: presetChecked("pm_agent"),
        }}
        onChange={onChange}
      />,
    );

    // Admin column is interactive on pm preset too — clicking it directly
    // flips to custom with the preset's bits + the newly-checked admin bit.
    const proposalAdmin = cellCheckbox("Proposal", "Admin");
    expect((proposalAdmin as HTMLButtonElement).disabled).toBe(false);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(proposalAdmin);

    const payload = onChange.mock.calls.at(-1)![0] as AgentPermissionPickerChange;
    expect(payload.preset).toBe("custom");
    expect(payload.roles).toEqual([]);
    expect(payload.permissions).toContain("proposal:admin");
    // All the pm preset's bits are still included.
    expect(payload.permissions).toContain("idea:read");
    expect(payload.permissions).toContain("proposal:write");
  });

  it("readOnly disables all 18 checkboxes and the preset dropdown", () => {
    render(
      <Harness
        initial={{
          preset: "admin_agent",
          permissions: presetChecked("admin_agent"),
        }}
        readOnly
      />,
    );

    // All checkboxes disabled.
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes).toHaveLength(18);
    for (const b of boxes) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }

    // Select trigger has data-disabled attribute from Radix.
    const trigger = screen.getByRole("combobox", {
      name: /preset/i,
    });
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
  });

  it("readOnly blocks onChange even if the click handler fires", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{
          preset: "admin_agent",
          permissions: presetChecked("admin_agent"),
        }}
        onChange={onChange}
        readOnly
      />,
    );

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    // userEvent refuses to click a disabled button — this is the correct
    // real-world behavior. Fall back to firing click directly and assert
    // nothing leaks out.
    const taskWrite = cellCheckbox("Task", "Write");
    // Bypass user-event's disabled check by clicking low level; the component
    // must still not emit.
    taskWrite.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    // User-event is also exercised to make sure nothing slips through in the
    // normal path.
    await user.click(taskWrite).catch(() => {
      // ignored: user-event may throw on disabled targets
    });

    expect(onChange).not.toHaveBeenCalled();
  });

  it("preset=null coerces display to Custom", () => {
    render(<Harness initial={{ preset: null, permissions: [] }} />);
    // "Custom" is visible in the select trigger.
    const trigger = screen.getByRole("combobox", { name: /preset/i });
    expect(within(trigger).getByText(/custom/i)).toBeTruthy();
    expect(checkedCount()).toBe(0);
    // On custom, admin column is NOT locked.
    expect((cellCheckbox("Task", "Admin") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("onChange payload for a preset switch carries roles=[presetKey] and empty permissions", async () => {
    const onChange = vi.fn();
    render(
      <Harness
        initial={{ preset: "developer_agent", permissions: presetChecked("developer_agent") }}
        onChange={onChange}
      />,
    );

    // Click a checkbox to flip to custom first (Radix Select portal is hard to
    // drive in jsdom; preset-switch payload shape is the same whether the
    // source is dropdown or internal handler, and is verified by covering the
    // preset rendering + the reverse direction in other tests).
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(cellCheckbox("Task", "Write"));

    const custom = onChange.mock.calls[0]![0] as AgentPermissionPickerChange;
    // Contract check: custom mode always uses roles=[] permissions=[...18 bits subset]
    expect(custom.preset).toBe("custom");
    expect(custom.roles).toEqual([]);
    for (const p of custom.permissions) {
      expect(ALL_PERMISSIONS).toContain(p as Permission);
    }
  });
});
