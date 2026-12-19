import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-handler";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";
import { DESIGN_PERMISSIONS, requireWorkspaceAdmin } from "../permissions";

const user = (workspaceAdmin?: boolean): UserAuthContext => ({ type: "user", companyUuid: "c", actorUuid: "u", workspaceAdmin });
const agent: AgentAuthContext = { type: "agent", companyUuid: "c", actorUuid: "a", roles: ["admin"], permissions: ["project:admin"], agentName: "x" };

describe("design permissions", () => {
  it("maps read/write to the interim document permissions", () => {
    expect(DESIGN_PERMISSIONS).toEqual({ read: "document:read", write: "document:write" });
  });

  it("allows a workspace admin user", () => {
    expect(() => requireWorkspaceAdmin(user(true))).not.toThrow();
  });

  it.each([
    ["a non-admin user", user(false)],
    ["a user without the flag", user()],
    ["an agent, even with project:admin", agent],
  ])("refuses %s with 403", (_name, auth) => {
    try {
      requireWorkspaceAdmin(auth);
      throw new Error("expected a throw");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).status).toBe(403);
      expect((e as ApiError).code).toBe("FORBIDDEN");
    }
  });
});
