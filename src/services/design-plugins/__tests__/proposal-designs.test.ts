import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ designLink: { findMany: vi.fn() }, proposal: { findFirst: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import { proposalHasDesigns, proposalsWithDesigns } from "../proposal-designs";

beforeEach(() => {
  db.designLink.findMany.mockReset().mockResolvedValue([]);
  db.proposal.findFirst.mockReset();
});

describe("proposalsWithDesigns", () => {
  it("counts a design of the submission without a read, and reads the links of the others once, inside the company", async () => {
    db.designLink.findMany.mockResolvedValue([{ proposalUuid: "linked" }]);
    const found = await proposalsWithDesigns("company", [
      { uuid: "submitted", submittedDesigns: [{ linkUuid: "gone" }] },
      { uuid: "linked", submittedDesigns: [] },
      { uuid: "plain", submittedDesigns: null },
      { uuid: "odd", submittedDesigns: "not a list" },
    ]);
    expect([...found].sort()).toEqual(["linked", "submitted"]);
    expect(db.designLink.findMany).toHaveBeenCalledExactlyOnceWith({
      where: { companyUuid: "company", proposalUuid: { in: ["linked", "plain", "odd"] } },
      select: { proposalUuid: true },
      distinct: ["proposalUuid"],
    });
  });

  it("reads nothing when the submissions already answer, or when there is no proposal", async () => {
    expect([...await proposalsWithDesigns("company", [{ uuid: "a", submittedDesigns: [{}] }])]).toEqual(["a"]);
    expect((await proposalsWithDesigns("company", [])).size).toBe(0);
    expect(db.designLink.findMany).not.toHaveBeenCalled();
  });

  it("leaves out a link row without a proposal", async () => {
    db.designLink.findMany.mockResolvedValue([{ proposalUuid: null }]);
    expect((await proposalsWithDesigns("company", [{ uuid: "a", submittedDesigns: null }])).size).toBe(0);
  });
});

describe("proposalHasDesigns", () => {
  it("reads the proposal inside the company and answers for it", async () => {
    db.proposal.findFirst.mockResolvedValue({ uuid: "p", submittedDesigns: null });
    db.designLink.findMany.mockResolvedValue([{ proposalUuid: "p" }]);
    expect(await proposalHasDesigns("company", "p")).toBe(true);
    expect(db.proposal.findFirst).toHaveBeenCalledExactlyOnceWith({ where: { uuid: "p", companyUuid: "company" }, select: { uuid: true, submittedDesigns: true } });

    db.designLink.findMany.mockResolvedValue([]);
    expect(await proposalHasDesigns("company", "p")).toBe(false);
    db.proposal.findFirst.mockResolvedValue({ uuid: "p", submittedDesigns: [{ linkUuid: "gone" }] });
    expect(await proposalHasDesigns("company", "p")).toBe(true);
  });

  it("is false for a proposal that is not there, or of another company", async () => {
    db.proposal.findFirst.mockResolvedValue(null);
    expect(await proposalHasDesigns("company", "p")).toBe(false);
    expect(db.designLink.findMany).not.toHaveBeenCalled();
  });

  it("answers yes after a failed read, so the page opens and the approve window asks the server", async () => {
    db.proposal.findFirst.mockRejectedValue(new Error("database away"));
    expect(await proposalHasDesigns("company", "p")).toBe(true);
    db.proposal.findFirst.mockResolvedValue({ uuid: "p", submittedDesigns: null });
    db.designLink.findMany.mockRejectedValue(new Error("database away"));
    expect(await proposalHasDesigns("company", "p")).toBe(true);
  });
});
