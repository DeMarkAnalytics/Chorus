import { describe, expect, it } from "vitest";
import { countedStatus } from "../counted-status";

const EARLIER = new Date("2026-12-01T10:00:00Z");
const LATER = new Date("2026-12-01T11:00:00Z");
const NOTHING = { hostStatus: null, hostReadAt: null, hostError: null, reportedStatus: null, reportedAt: null };
const host = (hostStatus: string, hostReadAt = EARLIER) => ({ hostStatus, hostReadAt });
const report = (reportedStatus: string, reportedAt = LATER) => ({ reportedStatus, reportedAt });
const counted = (row: Partial<Parameters<typeof countedStatus>[0]>, connected = true) => countedStatus({ ...NOTHING, ...row }, { connected });

describe("which status of a pull request counts", () => {
  it("a merge that the host reported counts in every case", () => {
    for (const hostError of [null, "no_access", "timeout"]) {
      for (const connected of [true, false]) expect(counted({ ...host("merged"), ...report("closed"), hostError }, connected)).toBe("merged");
    }
  });

  // A report is enough only while Chorus can't read the host until a person changes something.
  describe.each<[string, { hostError: string | null }, boolean]>([
    ["no connection", { hostError: null }, false],
    ["no connection, and an error from before", { hostError: "timeout" }, false],
    ["not_connected", { hostError: "not_connected" }, true],
    ["no access", { hostError: "no_access" }, true],
    ["a refused token", { hostError: "auth" }, true],
    ["a token that can't be read", { hostError: "token_unreadable" }, true],
  ])("with %s", (_name, error, connected) => {
    it("the newer of the host's status and the report counts", () => {
      expect(counted({ ...error, ...host("open"), ...report("merged") }, connected)).toBe("merged");
      expect(counted({ ...error, ...host("open", LATER), ...report("merged", EARLIER) }, connected)).toBe("open");
      expect(counted({ ...error, ...host("closed", LATER), ...report("merged", LATER) }, connected)).toBe("closed");
    });

    it("the only one there is counts, and without either it is unknown", () => {
      expect(counted({ ...error, ...report("merged") }, connected)).toBe("merged");
      expect(counted({ ...error, ...host("approved") }, connected)).toBe("approved");
      expect(counted(error, connected)).toBe("unknown");
    });
  });

  describe.each<[string, string | null]>([
    ["a check that succeeded", null], ["a rate limit", "rate_limited"], ["a timeout", "timeout"], ["an error of the host", "upstream"],
  ])("after %s", (_name, hostError) => {
    it("only the host's last status counts, and before the first one it is unknown", () => {
      expect(counted({ hostError, ...host("open"), ...report("merged") })).toBe("open");
      expect(counted({ hostError, ...report("merged") })).toBe("unknown");
    });
  });
});
