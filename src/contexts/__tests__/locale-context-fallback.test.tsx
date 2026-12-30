// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { useTranslations } from "next-intl";
import { expect, it, vi } from "vitest";
import { PRODUCT_NAME } from "@/lib/brand";
import { LocaleProvider } from "../locale-context";

const logged = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger-client", () => ({ clientLogger: { error: logged } }));
vi.mock("../../../messages/ko.json", () => { throw new Error("offline"); });

function Welcome() {
  return <p>{useTranslations("dashboard")("welcome")}</p>;
}

it("puts the product name into the English messages when a language file cannot be loaded", async () => {
  localStorage.setItem("chorus-locale", "ko");
  render(<LocaleProvider><Welcome /></LocaleProvider>);
  expect(await screen.findByText(`Welcome to ${PRODUCT_NAME}`, {}, { timeout: 4_000 })).toBeTruthy();
  expect(logged).toHaveBeenCalledOnce();
});
