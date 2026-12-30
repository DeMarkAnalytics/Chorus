import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "@/lib/brand";

const { connection } = vi.hoisted(() => ({ connection: vi.fn(async () => {}) }));
vi.mock("next/server", () => ({ connection }));
vi.mock("next/font/google", () => ({ Geist: () => ({ variable: "sans" }), Geist_Mono: () => ({ variable: "mono" }) }));
vi.mock("@/contexts/locale-context", () => ({ LocaleProvider: () => null }));
vi.mock("@/components/theme-provider", () => ({ ThemeProvider: () => null }));
vi.mock("@/components/progress-provider", () => ({ ProgressProvider: () => null }));

import RootLayout, { generateMetadata } from "../layout";
import manifest from "../manifest";

const inPublic = (address: string) => existsSync(path.resolve(__dirname, "../../../public", `.${address}`));

afterEach(() => vi.unstubAllEnvs());

describe("page titles and shared links", () => {
  it("name the product", async () => {
    const metadata = await generateMetadata();
    expect(metadata.title).toEqual({ default: PRODUCT_NAME, template: `%s | ${PRODUCT_NAME}` });
    expect(metadata.openGraph).toMatchObject({ title: PRODUCT_NAME, siteName: PRODUCT_NAME });
  });

  it("take the address of the running server, not the one of the build", async () => {
    vi.stubEnv("NEXTAUTH_URL", "https://app.example.test");
    expect((await generateMetadata()).metadataBase?.href).toBe("https://app.example.test/");
    expect(connection).toHaveBeenCalled();
    for (const wrong of ["", "app.example.test", "app.example.test:8637", "localhost:8637"]) {
      vi.stubEnv("NEXTAUTH_URL", wrong);
      expect((await generateMetadata()).metadataBase).toBeUndefined();
    }
  });

  it("have pictures that exist", async () => {
    const { icons, openGraph } = await generateMetadata();
    const pictures = [(icons as { apple: { url: string } }).apple.url, ...(openGraph?.images as { url: string }[]).map(({ url }) => url), ...(manifest().icons ?? []).map(({ src }) => src)];
    expect(pictures).toHaveLength(6);
    expect(pictures.filter((address) => !inPublic(address))).toEqual([]);
  });
});

it("sets the fonts on <html>, where the theme reads them", () => {
  const html = RootLayout({ children: null });
  expect(html.type).toBe("html");
  expect(html.props.className).toContain("sans mono");
});
