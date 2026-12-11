// @vitest-environment jsdom
//
// Toggle / ToggleGroup — shadcn primitives over the `radix-ui` umbrella package.
// Pins selection, the Radix ARIA contract, variant/size inheritance, `spacing`
// and the theme-token-only styling.

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import * as React from "react";

import { Toggle, toggleVariants } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

afterEach(cleanup);

function SingleGroup(props: React.ComponentProps<typeof ToggleGroup>) {
  return (
    <ToggleGroup aria-label="Align" {...props}>
      <ToggleGroupItem value="a" aria-label="A" />
      <ToggleGroupItem value="b" aria-label="B" />
      <ToggleGroupItem value="c" aria-label="C" />
    </ToggleGroup>
  );
}

const item = (name: string) => screen.getByLabelText(name);

describe("ToggleGroup type=single", () => {
  it("selects one item, deselects the previous one and reports a string", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<SingleGroup type="single" onValueChange={onValueChange} />);

    await user.click(item("A"));
    expect(item("A")).toHaveAttribute("data-state", "on");
    expect(onValueChange).toHaveBeenLastCalledWith("a");

    await user.click(item("B"));
    expect(item("A")).toHaveAttribute("data-state", "off");
    expect(item("B")).toHaveAttribute("data-state", "on");
    expect(onValueChange).toHaveBeenLastCalledWith("b");
  });

  it("deselects the on item when it is clicked again (reports an empty string)", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<SingleGroup type="single" defaultValue="a" onValueChange={onValueChange} />);

    await user.click(item("A"));
    expect(item("A")).toHaveAttribute("data-state", "off");
    expect(onValueChange).toHaveBeenLastCalledWith("");
  });

  it("honours defaultValue (uncontrolled)", () => {
    render(<SingleGroup type="single" defaultValue="b" />);
    expect(item("B")).toHaveAttribute("data-state", "on");
    expect(item("A")).toHaveAttribute("data-state", "off");
  });

  it("is driven by value when controlled, ignoring clicks until the parent updates", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { rerender } = render(
      <SingleGroup type="single" value="a" onValueChange={onValueChange} />,
    );

    await user.click(item("B"));
    expect(onValueChange).toHaveBeenLastCalledWith("b");
    expect(item("A")).toHaveAttribute("data-state", "on");
    expect(item("B")).toHaveAttribute("data-state", "off");

    rerender(<SingleGroup type="single" value="b" onValueChange={onValueChange} />);
    expect(item("B")).toHaveAttribute("data-state", "on");
    expect(item("A")).toHaveAttribute("data-state", "off");
  });

  it("exposes the radio contract: role=group, role=radio + aria-checked, no aria-pressed", () => {
    render(<SingleGroup type="single" defaultValue="a" />);
    expect(screen.getByRole("group", { name: "Align" })).toHaveAttribute(
      "data-slot",
      "toggle-group",
    );
    expect(item("A")).toHaveAttribute("role", "radio");
    expect(item("A")).toHaveAttribute("aria-checked", "true");
    expect(item("B")).toHaveAttribute("aria-checked", "false");
    expect(item("A")).not.toHaveAttribute("aria-pressed");
  });
});

describe("ToggleGroup type=multiple", () => {
  it("allows several items on at once and reports an array", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<SingleGroup type="multiple" onValueChange={onValueChange} />);

    await user.click(item("A"));
    await user.click(item("C"));
    expect(item("A")).toHaveAttribute("data-state", "on");
    expect(item("B")).toHaveAttribute("data-state", "off");
    expect(item("C")).toHaveAttribute("data-state", "on");
    expect(onValueChange).toHaveBeenLastCalledWith(["a", "c"]);

    await user.click(item("A"));
    expect(item("A")).toHaveAttribute("data-state", "off");
    expect(onValueChange).toHaveBeenLastCalledWith(["c"]);
  });

  it("honours defaultValue (uncontrolled)", () => {
    render(<SingleGroup type="multiple" defaultValue={["a", "b"]} />);
    expect(item("A")).toHaveAttribute("data-state", "on");
    expect(item("B")).toHaveAttribute("data-state", "on");
    expect(item("C")).toHaveAttribute("data-state", "off");
  });

  it("is driven by value when controlled", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { rerender } = render(
      <SingleGroup type="multiple" value={["c"]} onValueChange={onValueChange} />,
    );
    expect(item("C")).toHaveAttribute("data-state", "on");

    await user.click(item("A"));
    expect(onValueChange).toHaveBeenLastCalledWith(["c", "a"]);
    expect(item("A")).toHaveAttribute("data-state", "off");

    rerender(<SingleGroup type="multiple" value={["c", "a"]} onValueChange={onValueChange} />);
    expect(item("A")).toHaveAttribute("data-state", "on");
  });

  it("exposes the toggle-button contract: aria-pressed, no radio role or aria-checked", () => {
    render(<SingleGroup type="multiple" defaultValue={["a"]} />);
    expect(item("A")).toHaveAttribute("aria-pressed", "true");
    expect(item("B")).toHaveAttribute("aria-pressed", "false");
    expect(item("A")).not.toHaveAttribute("role", "radio");
    expect(item("A")).not.toHaveAttribute("aria-checked");
  });
});

describe("standalone Toggle", () => {
  it("toggles data-state/aria-pressed and reports the pressed boolean", async () => {
    const user = userEvent.setup();
    const onPressedChange = vi.fn();
    render(
      <Toggle aria-label="Bold" onPressedChange={onPressedChange}>
        B
      </Toggle>,
    );
    const toggle = screen.getByRole("button", { name: "Bold" });
    expect(toggle).toHaveAttribute("data-slot", "toggle");
    expect(toggle).toHaveAttribute("data-state", "off");
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("data-state", "on");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(onPressedChange).toHaveBeenLastCalledWith(true);
  });

  it("merges className after the variant classes", () => {
    render(
      <Toggle aria-label="X" className="custom-class">
        X
      </Toggle>,
    );
    expect(screen.getByRole("button", { name: "X" })).toHaveClass("custom-class", "inline-flex");
  });
});

describe("variant and size", () => {
  it("passes the group's variant and size to every item", () => {
    render(
      <SingleGroup type="single" variant="outline" size="sm" />,
    );
    for (const name of ["A", "B", "C"]) {
      expect(item(name)).toHaveAttribute("data-variant", "outline");
      expect(item(name)).toHaveAttribute("data-size", "sm");
      expect(item(name)).toHaveClass("border-input", "h-8");
    }
    expect(screen.getByRole("group")).toHaveAttribute("data-variant", "outline");
    expect(screen.getByRole("group")).toHaveAttribute("data-size", "sm");
  });

  it("lets an item-level variant and size override the group's", () => {
    render(
      <ToggleGroup type="single" aria-label="g" variant="outline" size="sm">
        <ToggleGroupItem value="a" aria-label="A" />
        <ToggleGroupItem value="b" aria-label="B" variant="default" size="lg" />
      </ToggleGroup>,
    );
    expect(item("A")).toHaveAttribute("data-variant", "outline");
    expect(item("A")).toHaveAttribute("data-size", "sm");
    expect(item("B")).toHaveAttribute("data-variant", "default");
    expect(item("B")).toHaveAttribute("data-size", "lg");
    expect(item("B")).toHaveClass("h-10", "bg-transparent");
    expect(item("B")).not.toHaveClass("border-input");
    expect(item("B")).not.toHaveClass("h-8");
  });

  it("falls back to the default variant and size classes when none is set", () => {
    render(<SingleGroup type="single" />);
    expect(item("A")).toHaveClass("h-9", "bg-transparent");
    expect(item("A")).not.toHaveClass("border-input");
  });

  it.each([
    ["sm", "h-8"],
    ["default", "h-9"],
    ["lg", "h-10"],
  ] as const)("size=%s sets %s", (size, heightClass) => {
    render(<SingleGroup type="single" size={size} />);
    expect(item("A")).toHaveClass(heightClass);
  });

  it("exposes the same variants on a standalone Toggle via toggleVariants", () => {
    expect(toggleVariants({ variant: "outline", size: "lg" })).toContain("border-input");
    expect(toggleVariants({ variant: "outline", size: "lg" })).toContain("h-10");
  });
});

describe("spacing", () => {
  it("defaults to 0: joined items, data-spacing=0, --gap=0", () => {
    render(<SingleGroup type="single" />);
    const group = screen.getByRole("group");
    expect(group).toHaveAttribute("data-spacing", "0");
    expect(group.style.getPropertyValue("--gap")).toBe("0");
    for (const name of ["A", "B", "C"]) {
      expect(item(name)).toHaveAttribute("data-spacing", "0");
      // the joined-corner rules are keyed on data-spacing=0 ...
      expect(item(name).className).toContain("data-[spacing=0]:rounded-none");
      expect(item(name).className).toContain("data-[spacing=0]:first:rounded-l-md");
      expect(item(name).className).toContain("data-[spacing=0]:last:rounded-r-md");
    }
  });

  it("spacing>0 sets data-spacing/--gap on the group and items, so those rules stop applying", () => {
    render(<SingleGroup type="single" variant="outline" spacing={2} />);
    const group = screen.getByRole("group");
    expect(group).toHaveAttribute("data-spacing", "2");
    expect(group.style.getPropertyValue("--gap")).toBe("2");
    expect(group.className).toContain("gap-[--spacing(var(--gap))]");
    for (const name of ["A", "B", "C"]) {
      // ... and the item keeps toggleVariants' own rounded-md (fully rounded)
      expect(item(name)).toHaveAttribute("data-spacing", "2");
      expect(item(name)).toHaveClass("rounded-md");
    }
  });

  it("the joined-corner selectors only match data-spacing=0 (never the spaced value)", () => {
    const { rerender } = render(<SingleGroup type="single" spacing={0} />);
    const matches = () =>
      item("A").matches('[data-spacing="0"]') ;
    expect(matches()).toBe(true);
    rerender(<SingleGroup type="single" spacing={3} />);
    expect(matches()).toBe(false);
  });

  it("the joined outline group carries the shared shadow on the root, not the items", () => {
    render(<SingleGroup type="single" variant="outline" />);
    expect(screen.getByRole("group").className).toContain(
      "data-[spacing=0]:data-[variant=outline]:shadow-xs",
    );
    expect(item("A").className).toContain("data-[spacing=0]:shadow-none");
  });
});

describe("disabled", () => {
  it("a disabled item cannot be toggled and carries data-disabled", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <ToggleGroup type="single" aria-label="g" onValueChange={onValueChange}>
        <ToggleGroupItem value="a" aria-label="A" disabled />
        <ToggleGroupItem value="b" aria-label="B" />
      </ToggleGroup>,
    );
    expect(item("A")).toBeDisabled();
    expect(item("A")).toHaveAttribute("data-disabled");
    await user.click(item("A"));
    expect(onValueChange).not.toHaveBeenCalled();
    expect(item("A")).toHaveAttribute("data-state", "off");

    await user.click(item("B"));
    expect(onValueChange).toHaveBeenCalledWith("b");
  });

  it("a disabled group disables every item", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<SingleGroup type="multiple" disabled onValueChange={onValueChange} />);
    for (const name of ["A", "B", "C"]) expect(item(name)).toBeDisabled();
    await user.click(item("A"));
    expect(onValueChange).not.toHaveBeenCalled();
  });
});

describe("keyboard", () => {
  it("roves focus with the arrow keys, wrapping at the ends", async () => {
    const user = userEvent.setup();
    render(<SingleGroup type="single" />);

    await user.tab();
    expect(item("A")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(item("B")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(item("C")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(item("A")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(item("C")).toHaveFocus();
  });

  it("skips disabled items while roving", async () => {
    const user = userEvent.setup();
    render(
      <ToggleGroup type="single" aria-label="g">
        <ToggleGroupItem value="a" aria-label="A" />
        <ToggleGroupItem value="b" aria-label="B" disabled />
        <ToggleGroupItem value="c" aria-label="C" />
      </ToggleGroup>,
    );
    await user.tab();
    expect(item("A")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(item("C")).toHaveFocus();
  });

  it("is a single tab stop and toggles the focused item with Space and Enter", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SingleGroup type="multiple" />
        <button type="button">after</button>
      </>,
    );
    await user.tab();
    expect(item("A")).toHaveFocus();
    await user.keyboard(" ");
    expect(item("A")).toHaveAttribute("data-state", "on");
    await user.keyboard("{Enter}");
    expect(item("A")).toHaveAttribute("data-state", "off");

    await user.tab();
    expect(screen.getByRole("button", { name: "after" })).toHaveFocus();
  });
});

describe("theme tokens", () => {
  it("on-state, hover, focus ring and outline border come from theme tokens", () => {
    render(<SingleGroup type="single" variant="outline" defaultValue="a" />);
    const outline = item("A").className;
    for (const token of [
      "data-[state=on]:bg-accent",
      "data-[state=on]:text-accent-foreground",
      "hover:bg-accent",
      "hover:text-accent-foreground",
      "focus-visible:border-ring",
      "focus-visible:ring-ring/50",
      "border-input",
      "aria-invalid:border-destructive",
    ]) {
      expect(outline).toContain(token);
    }

    cleanup();
    render(<SingleGroup type="single" defaultValue="a" />);
    const plain = item("A").className;
    for (const token of ["hover:bg-muted", "hover:text-muted-foreground", "bg-transparent"]) {
      expect(plain).toContain(token);
    }
  });

  // Colour utilities that are not theme tokens: hex/rgb/hsl literals and raw palette classes.
  const RAW_COLOUR =
    /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(|(?:^|[\s:\[])(?:bg|text|border|ring|from|to|via|fill|stroke|outline|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?(?:\/\d+)?(?=[\s"'`\]]|$)/;

  it.each(["toggle.tsx", "toggle-group.tsx"])("%s has no literal or raw-palette colours", (file) => {
    const src = readFileSync(path.resolve(__dirname, "..", file), "utf8");
    expect(src).not.toMatch(RAW_COLOUR);
  });

  it("the raw-colour guard actually catches offenders", () => {
    for (const bad of ["bg-gray-100", "text-[#fff]", "border-white", "bg-red-500/50", "ring-[rgb(1,2,3)]"]) {
      expect(bad).toMatch(RAW_COLOUR);
    }
    for (const ok of ["bg-accent", "text-accent-foreground", "border-input", "ring-ring/50", "bg-transparent"]) {
      expect(ok).not.toMatch(RAW_COLOUR);
    }
  });
});

describe("imports", () => {
  it.each(["toggle.tsx", "toggle-group.tsx"])("%s imports Radix from the umbrella package", (file) => {
    const src = readFileSync(path.resolve(__dirname, "..", file), "utf8");
    expect(src).toMatch(/from "radix-ui"/);
    expect(src).not.toMatch(/@radix-ui\/react-toggle/);
  });
});
