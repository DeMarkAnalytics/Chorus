// "Dismiss" and "Not now" are the same action of the list: the key says whether it hides a stopped agent or a pull request.
import { beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: auth }));
const stops = vi.hoisted(() => ({ dismissStop: vi.fn(), undoDismissStop: vi.fn(), requestStopWake: vi.fn(), cancelStopWake: vi.fn() }));
vi.mock("@/services/pending-wake.service", () => stops);
const pullRequests = vi.hoisted(() => ({ hidePullRequest: vi.fn(), showPullRequestAgain: vi.fn() }));
vi.mock("@/services/pull-request-pending.service", () => ({ PULL_REQUEST_KEY: "pull_request_ready:", ...pullRequests }));

import { dismissFromPending, undoDismissFromPending } from "../actions";

const person = { type: "user", companyUuid: "c1", actorUuid: "u1" };
const all = { ...stops, ...pullRequests };

beforeEach(() => {
  vi.clearAllMocks();
  auth.mockResolvedValue(person);
  for (const action of Object.values(all)) action.mockResolvedValue({ ok: true });
});

it.each([
  ["pull_request_ready:b1", dismissFromPending, "hidePullRequest"],
  ["pull_request_ready:b1", undoDismissFromPending, "showPullRequestAgain"],
  ["agent_stopped:t1", dismissFromPending, "dismissStop"],
  ["agent_stopped:t1", undoDismissFromPending, "undoDismissStop"],
] as const)("%s: %o runs %s", async (key, action, expected) => {
  expect(await action(key, "v1")).toEqual({ success: true });
  expect(all[expected]).toHaveBeenCalledExactlyOnceWith(person, key, "v1");
  expect(Object.values(all).filter(({ mock }) => mock.calls.length)).toHaveLength(1);
});

it("a pull request that changed meanwhile is refused, and so is an agent", async () => {
  pullRequests.hidePullRequest.mockResolvedValue({ ok: false, reason: "stale" });
  expect(await dismissFromPending("pull_request_ready:b1", "v1")).toEqual({ success: false, code: "stale" });
  auth.mockResolvedValue({ ...person, type: "agent" });
  expect(await undoDismissFromPending("pull_request_ready:b1", "v1")).toEqual({ success: false, code: "unauthorized" });
  expect(pullRequests.showPullRequestAgain).not.toHaveBeenCalled();
});
