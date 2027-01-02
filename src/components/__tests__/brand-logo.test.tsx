// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrandLogo } from "@/components/brand-logo";
import { BRAND_PICTURES, PRODUCT_NAME } from "@/lib/brand";

describe("BrandLogo", () => {
  it.each(["logo", "mark"] as const)("shows the %s for light and the one for dark, never both", (kind) => {
    render(<BrandLogo kind={kind} className="h-10" />);
    const [light, dark] = screen.getAllByAltText(PRODUCT_NAME);
    expect(light).toHaveAttribute("src", BRAND_PICTURES[kind].onLight);
    expect(light).toHaveClass("h-10", "dark:hidden");
    expect(dark).toHaveAttribute("src", BRAND_PICTURES[kind].onDark);
    expect(dark).toHaveClass("h-10", "hidden", "dark:block");
  });

  it("has a file for each picture", () => {
    const { logo, mark, icon } = BRAND_PICTURES;
    for (const file of [logo.onLight, logo.onDark, mark.onLight, mark.onDark, icon]) {
      expect(existsSync(path.resolve(__dirname, "../../../public", `.${file}`)), file).toBe(true);
    }
  });
});
