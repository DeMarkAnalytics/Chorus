import { describe, expect, it, vi } from "vitest";
import { rankByCapabilities } from "../agent-capabilities.service";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { agent: { findMany } } }));

const candidates = ["a", "b"].map(agentUuid => ({
  agentUuid, agentName: agentUuid, activeCount: 0, eligible: true,
  missingPermissions: [], online: true, hasProjectAccess: true,
}));
const snapshot = (...names: string[]) => ({
  claudeCodeVersion: "2.1.332",
  items: names.map(name => ({ name, type: "skill", source: "custom" })),
});
const rank = () => rankByCapabilities("company", candidates, "Run FIGMA-sync, then check C++.");

describe("task capability ranking", () => {
  it("promotes the strongest match and explains it without duplicate votes", async () => {
    findMany.mockResolvedValue([
      { uuid: "a", capabilitySnapshot: snapshot("C++", "c++") },
      { uuid: "b", capabilitySnapshot: snapshot("figma-sync", "C++") },
    ]);
    expect(await rank()).toEqual([{ ...candidates[1], matchedCapabilities: ["figma-sync", "C++"] }]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyUuid: "company", builtInKind: null, uuid: { in: ["a", "b"] } },
    }));
  });

  it("keeps the original tie for nonmatches and built-ins", async () => {
    findMany.mockResolvedValue([{ uuid: "a", capabilitySnapshot: snapshot("syncer", "igma") },
      { uuid: "b", capabilitySnapshot: { claudeCodeVersion: "2.1.332",
        items: [{ type: "skill", name: "debug", source: "builtin" }] } }]);
    expect(await rankByCapabilities("company", candidates, "debug figma-sync")).toEqual(candidates);
  });

  it("ignores builtin sources on unknown versions but counts same-name custom tools", async () => {
    const report = (source: string) => ({
      claudeCodeVersion: "unknown", items: [{ type: "tool", name: "Read", source }],
    });
    findMany.mockResolvedValue([{ uuid: "a", capabilitySnapshot: report("builtin") }]);
    expect(await rankByCapabilities("company", candidates, "Read")).toEqual(candidates);
    findMany.mockResolvedValue([{ uuid: "b", capabilitySnapshot: report("plugin") }]);
    expect(await rankByCapabilities("company", candidates, "Read")).toEqual([
      { ...candidates[1], matchedCapabilities: ["Read"] },
    ]);
  });

  it("does not rank an agent higher for a skill of unknown source", async () => {
    const report = (source: string) => ({ claudeCodeVersion: "2.1.332", items: [{ type: "skill", name: "review", source }] });
    const text = "Review the new settings page";
    findMany.mockResolvedValue([{ uuid: "a", capabilitySnapshot: report("unknown") }]);
    expect(await rankByCapabilities("company", candidates, text)).toEqual(candidates);
    findMany.mockResolvedValue([{ uuid: "a", capabilitySnapshot: report("project.skills") }]);
    expect(await rankByCapabilities("company", candidates, text)).toEqual([{ ...candidates[0], matchedCapabilities: ["review"] }]);
  });

  it("keeps unreported agents tied with empty inventories", async () => {
    findMany.mockResolvedValue([{ uuid: "a", capabilitySnapshot: null }, { uuid: "b", capabilitySnapshot: snapshot() }]);
    expect(await rank()).toEqual(candidates);
  });

  it("preserves equal matches for the lead", async () => {
    findMany.mockResolvedValue(candidates.map(({ agentUuid: uuid }) => ({ uuid, capabilitySnapshot: snapshot("C++") })));
    expect(await rank()).toEqual(candidates.map(member => ({ ...member, matchedCapabilities: ["C++"] })));
  });
});
