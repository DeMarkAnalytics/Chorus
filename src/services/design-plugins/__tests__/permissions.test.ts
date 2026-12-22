import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-handler";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";
import { DESIGN_PERMISSIONS, canWriteDesign, requireDesignPermission, requireWorkspaceAdmin } from "../permissions";

const user = (workspaceAdmin?: boolean): UserAuthContext => ({ type: "user", companyUuid: "c", actorUuid: "u", workspaceAdmin });
const agent: AgentAuthContext = { type: "agent", companyUuid: "c", actorUuid: "a", roles: ["admin"], permissions: ["project:admin"], agentName: "x" };

describe("design permissions", () => {
  it("maps design actions to design permissions", () => {
    expect(DESIGN_PERMISSIONS).toEqual({ read: "design:read", write: "design:write", admin: "design:admin" });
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
    expect(refuses(withPerms(["design:read"]), "read")).toBeNull();
    expect(refuses(withPerms(["design:read"]), "write")).toBe(403);
    expect(refuses(withPerms(["design:write"]), "write")).toBeNull();
    expect(refuses(withPerms(["project:admin"]), "read")).toBe(403);
  });

  it("refuses a super admin", () => {
    expect(refuses({ type: "super_admin", companyUuid: "c", actorUuid: "s" }, "read")).toBe(403);
  });
});

describe("canWriteDesign", () => {
  const writer: AgentAuthContext = { ...agent, permissions: [DESIGN_PERMISSIONS.write] };

  it("lets a workspace admin or designer write, and keeps a plain user read-only", () => {
    expect(canWriteDesign(user(true), true)).toBe(true);
    const designer: UserAuthContext = { ...user(), designer: true };
    expect(canWriteDesign(designer, true)).toBe(true);
    expect(canWriteDesign(user(), true)).toBe(false);
  });

  it("keeps a project viewer read-only even with design:write", () => {
    expect(canWriteDesign(user(true), false)).toBe(false);
  });

  it("requires the mapped write permission for an agent", () => {
    expect(canWriteDesign(writer, true)).toBe(true);
    expect(canWriteDesign(agent, true)).toBe(false);
    expect(canWriteDesign(writer, false)).toBe(false);
  });

  it("gives a super admin no write access, as the services refuse it", () => {
    expect(canWriteDesign({ type: "super_admin", companyUuid: "c", actorUuid: "s" } as never, true)).toBe(false);
  });
});
