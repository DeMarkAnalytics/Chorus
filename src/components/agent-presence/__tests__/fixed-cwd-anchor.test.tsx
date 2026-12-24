// @vitest-environment jsdom

import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FixedCwdAnchor } from "@/components/agent-presence/fixed-cwd-anchor";

vi.mock("next/navigation", () => ({
  useParams: () => ({ uuid: "project-1" }),
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

describe("FixedCwdAnchor", () => {
  it("renders the immutable host/cwd anchor and project settings link", () => {
    render(
      <FixedCwdAnchor
        target={{
          actorUserUuid: "user-1",
          agentUuid: "agent-1",
          source: "project_fixed",
          host: "build-host",
          cwd: "/workspace/chorus",
          availability: "offline",
          promptPolicy: "suppress",
          connectionUuid: null,
          agentInstanceUuid: "instance-1",
        }}
      />,
    );

    expect(screen.getByRole("region", { name: "title" })).toBeTruthy();
    expect(screen.getByText("build-host")).toBeTruthy();
    expect(screen.getByText("/workspace/chorus")).toBeTruthy();
    expect(screen.getByText("availability.offline")).toBeTruthy();
    expect(screen.getByRole("link", { name: "manage" }).getAttribute("href")).toBe(
      "/projects/project-1/dashboard?settings=agent-cwds",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the idea instead of the project settings for an idea's folder", () => {
    const target = {
      actorUserUuid: "user-1", agentUuid: "agent-1", source: "registered_instance", host: "build-host", cwd: "/workspace/idea",
      availability: "ready", promptPolicy: "none", connectionUuid: null, agentInstanceUuid: "instance-1",
    } as const;
    const link = { uuid: "idea-1", title: "Pinned idea", projectUuid: "project-2" };
    const { rerender } = render(<FixedCwdAnchor target={target} followedIdea={{ isRoot: true, link }} />);
    expect(screen.getByRole("region", { name: "ideaTitle" }).textContent).toContain("ideaNote");
    expect(screen.getByRole("link", { name: "Pinned idea" }).getAttribute("href")).toBe("/projects/project-2/dashboard?panel=idea-1");
    expect(screen.queryByRole("link", { name: "manage" })).toBeNull();

    rerender(<FixedCwdAnchor target={{ ...target, host: "" }} followedIdea={{ isRoot: false, link: null }} />);
    expect(screen.getByRole("region").textContent).toContain("ideaSessionNote");
    expect(screen.getByText("unknown")).toBeTruthy();
    expect(screen.getByText("/workspace/idea")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
