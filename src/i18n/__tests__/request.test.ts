import { describe, expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "@/lib/brand";
import { locales } from "../config";

let cookie: string | undefined;
vi.mock("next-intl/server", () => ({ getRequestConfig: (config: unknown) => config }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (cookie ? { value: cookie } : undefined) }) }));

import request from "../request";

const load = request as unknown as () => Promise<{ locale: string; messages: { common: { appName: string } } }>;

describe("messages of server components", () => {
  it.each([...locales, undefined, "xx"])("hold the product name with the language cookie %s", async (value) => {
    cookie = value;
    const { locale, messages } = await load();
    expect(locale).toBe(locales.find((known) => known === value) ?? "en");
    expect(messages.common.appName).toBe(PRODUCT_NAME);
    expect(JSON.stringify(messages)).not.toContain("%PRODUCT%");
  });
});
