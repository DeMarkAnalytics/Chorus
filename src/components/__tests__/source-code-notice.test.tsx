// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

import { SourceCodeNotice } from "@/components/source-code-notice";
import publishing from "../../../config/publishing.json";

describe("SourceCodeNotice", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("links to the fork's source in a new tab and names the licence", () => {
    render(<SourceCodeNotice />);
    const link = screen.getByRole("link", { name: "sourceNotice.aria" });
    expect(link.getAttribute("href")).toBe(`https://github.com/${publishing.repository}`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("(AGPL-3.0)")).toBeTruthy();
  });

  it("shows the short build commit when NEXT_PUBLIC_GIT_SHA is set", () => {
    vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "44b99800297c3f339e5b9c85e160e0a8b3dd92e4");
    render(<SourceCodeNotice />);
    expect(screen.getByText("· 44b9980")).toBeTruthy();
  });

  it.each(["", "  ", "unknown"])("omits the commit when NEXT_PUBLIC_GIT_SHA is %j", (sha) => {
    vi.stubEnv("NEXT_PUBLIC_GIT_SHA", sha);
    const { container } = render(<SourceCodeNotice />);
    expect(container.querySelector(".font-mono")).toBeNull();
  });
});
