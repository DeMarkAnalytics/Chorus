// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useTranslations } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { locales } from "@/i18n/config";
import { PRODUCT_NAME } from "@/lib/brand";

const logged = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger-client", () => ({ clientLogger: { error: logged } }));

function Welcome() {
  return <p>{useTranslations("dashboard")("welcome")}</p>;
}

async function welcomeIn(locale: string) {
  localStorage.setItem("chorus-locale", locale);
  const { LocaleProvider } = await import("../locale-context");
  render(<LocaleProvider><Welcome /></LocaleProvider>);
  return (await screen.findByText(new RegExp(PRODUCT_NAME))).textContent;
}

beforeEach(() => {
  vi.resetModules();
  logged.mockClear();
});
afterEach(() => {
  cleanup();
  vi.doUnmock("../../../messages/ko.json");
});

describe("LocaleProvider", () => {
  it.each(locales)("puts the product name into the messages in %s", async (locale) => {
    expect(await welcomeIn(locale)).toMatch(new RegExp(`^[^%]*${PRODUCT_NAME}[^%]*$`));
    expect(logged).not.toHaveBeenCalled();
  });

  it("puts it into the English messages too when a language file cannot be loaded", async () => {
    vi.doMock("../../../messages/ko.json", () => { throw new Error("offline"); });
    expect(await welcomeIn("ko")).toBe(`Welcome to ${PRODUCT_NAME}`);
    expect(logged).toHaveBeenCalledOnce();
  });
});
