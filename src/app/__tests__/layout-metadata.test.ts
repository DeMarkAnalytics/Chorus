import { describe, expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "@/lib/brand";

vi.mock("next/font/google", () => ({ Geist: () => ({ variable: "" }), Geist_Mono: () => ({ variable: "" }) }));
vi.mock("@/contexts/locale-context", () => ({ LocaleProvider: () => null }));
vi.mock("@/components/theme-provider", () => ({ ThemeProvider: () => null }));
vi.mock("@/components/progress-provider", () => ({ ProgressProvider: () => null }));

import { metadata } from "../layout";

describe("page titles and shared links", () => {
  it("name the product", () => {
    expect(metadata.title).toEqual({ default: PRODUCT_NAME, template: `%s | ${PRODUCT_NAME}` });
    expect(metadata.openGraph).toMatchObject({ title: PRODUCT_NAME, siteName: PRODUCT_NAME });
  });
});
