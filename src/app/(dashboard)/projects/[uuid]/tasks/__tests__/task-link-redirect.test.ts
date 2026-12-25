import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getProjectAccess: vi.fn(),
  requireEntityAccess: vi.fn(),
  ProjectNotFoundError: class extends Error {},
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.auth }));
vi.mock("@/services/project-access.service", () => ({
  getProjectAccess: mocks.getProjectAccess,
  requireEntityAccess: mocks.requireEntityAccess,
  ProjectNotFoundError: mocks.ProjectNotFoundError,
}));

import TaskDetailRedirect from "../[taskUuid]/page";

const AUTH = { type: "user", companyUuid: "company-1", actorUuid: "user-1" };

/** Next signals both outcomes by throwing an error whose digest names it. */
async function open(searchParams: Record<string, string | string[] | undefined> = {}) {
  const thrown = await TaskDetailRedirect({
    params: Promise.resolve({ uuid: "p", taskUuid: "task-1" }),
    searchParams: Promise.resolve(searchParams),
  }).then(() => null, (error: { digest?: string }) => error);
  return thrown?.digest;
}
const temporaryRedirect = (url: string) => `NEXT_REDIRECT;replace;${url};307;`;
const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue(AUTH);
  mocks.getProjectAccess.mockResolvedValue({ project: { uuid: "p" }, level: "viewer" });
  mocks.requireEntityAccess.mockResolvedValue({ projectUuid: "p" });
});

describe("/projects/<p>/tasks/<id>", () => {
  it("redirects to the board address, temporarily, after the access check", async () => {
    expect(await open()).toBe(temporaryRedirect("/projects/p/tasks?panel=task-1"));
    expect(mocks.requireEntityAccess).toHaveBeenCalledExactlyOnceWith(AUTH, "task", "task-1", "viewer");
  });

  it("keeps the other query parameters, repeated ones included", async () => {
    expect(await open({ tab: "activity", proposalUuids: "a,b", ideaUuid: "i", x: ["1", "2"], q: "a&b c", none: undefined }))
      .toBe(temporaryRedirect("/projects/p/tasks?panel=task-1&tab=activity&proposalUuids=a%2Cb&ideaUuid=i&x=1&x=2&q=a%26b+c"));
  });

  it("opens the task in the path, not one in ?panel= or ?task=", async () => {
    expect(await open({ panel: "other", task: ["other", "another"], tab: "activity" }))
      .toBe(temporaryRedirect("/projects/p/tasks?panel=task-1&tab=activity"));
  });

  it.each([
    ["the task is missing or hidden", () => mocks.requireEntityAccess.mockRejectedValue(new mocks.ProjectNotFoundError())],
    ["the task is in another project", () => mocks.requireEntityAccess.mockResolvedValue({ projectUuid: "other" })],
    ["the project is hidden", () => mocks.getProjectAccess.mockResolvedValue({ project: { uuid: "p" }, level: "none" })],
  ])("shows the 404 page when %s", async (_label, arrange) => {
    arrange();
    expect(await open()).toBe(NOT_FOUND);
  });

  it("sends a signed-out visitor to the login page", async () => {
    mocks.auth.mockResolvedValue(null);
    expect(await open()).toBe(temporaryRedirect("/login"));
  });
});
