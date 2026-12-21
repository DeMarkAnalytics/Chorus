import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-handler";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";
import { DESIGN_PERMISSIONS, requireDesignPermission, requireWorkspaceAdmin } from "../permissions";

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

describe("requireDesignPermission", () => {
  const refuses = (auth: Parameters<typeof requireDesignPermission>[0], kind: "read" | "write") => {
    try {
      requireDesignPermission(auth, kind);
      return null;
    } catch (e) {
      return (e as ApiError).status;
    }
  };

  it("restricts ordinary users to preview and lets designers edit without administering", () => {
    expect(refuses(user(false), "read")).toBeNull();
    expect(refuses(user(), "write")).toBe(403);
    const designer = { ...user(), designer: true };
    expect(refuses(designer, "read")).toBeNull();
    expect(refuses(designer, "write")).toBeNull();
    expect(() => requireWorkspaceAdmin(designer)).toThrow(ApiError);
    expect(refuses(user(true), "write")).toBeNull();
  });

  it("requires the mapped permission for an agent", () => {
    const withPerms = (permissions: AgentAuthContext["permissions"]) => ({ ...agent, permissions });
    expect(refuses(withPerms(["document:read"]), "read")).toBeNull();
    expect(refuses(withPerms(["document:read"]), "write")).toBe(403);
    expect(refuses(withPerms(["document:write"]), "write")).toBeNull();
    expect(refuses(withPerms(["project:admin"]), "read")).toBe(403);
  });

  it("refuses a super admin", () => {
    expect(refuses({ type: "super_admin", companyUuid: "c", actorUuid: "s" }, "read")).toBe(403);
  });
});
