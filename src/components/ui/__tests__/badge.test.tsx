// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Badge } from "../badge";

it.each(["success", "warning"] as const)("the %s badge has a surface, a text and an outline of its family", (variant) => {
  render(<Badge variant={variant}>State</Badge>);
  const badge = screen.getByText("State");
  expect(badge).toHaveClass(`bg-${variant}-surface`, `text-${variant}-text`, `border-${variant}-border`, "text-xs");
  expect(badge).not.toHaveClass("border-transparent");
});
