import { describe, expect, it } from "vitest";
import { isDeadlock } from "@/services/project-group-mutation.service";

describe("isDeadlock", () => {
  it.each([
    ["a pg error code", Object.assign(new Error("x"), { code: "40P01" })],
    ["Prisma's write-conflict code", Object.assign(new Error("x"), { code: "P2034" })],
    ["the server message", new Error("deadlock detected")],
    ["an adapter error in meta", Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40P01" } } } })],
    ["a wrapped cause", new Error("outer", { cause: Object.assign(new Error("x"), { code: "40P01" }) })],
  ])("recognizes %s", (_name, error) => expect(isDeadlock(error)).toBe(true));
  it.each([[new Error("boom")], [{ code: "23505" }], [null], ["40P01"]])("ignores %j", (error) => expect(isDeadlock(error)).toBe(false));
});
