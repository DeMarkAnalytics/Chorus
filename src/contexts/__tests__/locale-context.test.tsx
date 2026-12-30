// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useTranslations } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { locales } from "@/i18n/config";
import { PRODUCT_NAME } from "@/lib/brand";
import { LocaleProvider } from "../locale-context";

const logged = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger-client", () => ({ clientLogger: { error: logged } }));

function Welcome() {
  return <p>{useTranslations("dashboard")("welcome")}</p>;
}

afterEach(cleanup);

describe("LocaleProvider", () => {
  it.each(locales)("puts the product name into the messages in %s", async (locale) => {
    localStorage.setItem("chorus-locale", locale);
    render(<LocaleProvider><Welcome /></LocaleProvider>);
    const text = await screen.findByText(new RegExp(PRODUCT_NAME), {}, { timeout: 4_000 });
    expect(text.textContent).not.toContain("%");
    expect(logged).not.toHaveBeenCalled();
  });
});
