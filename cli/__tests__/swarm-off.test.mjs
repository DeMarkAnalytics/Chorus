// The daemon while swarm is off. Everything here uses the real constant.
import { expect, it, vi } from "vitest";
import { buildDaemon } from "../daemon.mjs";
import { SWARM_ENABLED } from "../swarm-enabled.mjs";

const silent = { info() {}, warn() {}, error() {} };

it("is off", () => {
  expect(SWARM_ENABLED).toBe(false);
});

it.each(["claude-code", "codex"])("%s reports no swarm ability and starts no swarm work", async (agentType) => {
  const reported = [];
  const store = { list: vi.fn(() => []), record: vi.fn(), remove: vi.fn() };
  const worktrees = { prepareWorktree: vi.fn(), cleanup: vi.fn(async () => []) };
  const resolveGitCommonDir = vi.fn(() => "/repo/.git");
  const daemon = buildDaemon({ url: "https://c", apiKey: "cho_x", agentUuid: "agent-1" }, {
    agentType, permissionMode: "yolo", logger: silent, spawner: { wake: vi.fn(), env: {}, platform: "linux" },
    mcpClient: { callTool: vi.fn(), disconnect: vi.fn() }, lineage: { resolve: vi.fn() },
    hooks: { onConnect: vi.fn(), onExecutionChange() {} },
    makeSseListener: (options) => { reported.push(options); return { connect: vi.fn(), disconnect: vi.fn() }; },
    swarmAttemptStore: store, swarmWorktreeManager: worktrees, resolveGitCommonDir,
  });
  await daemon.start();

  expect(reported).toHaveLength(1);
  expect(reported[0]).toMatchObject({ capabilities: [], gitCommonDir: null });
  expect(resolveGitCommonDir).not.toHaveBeenCalled();
  expect(daemon.router.dispatchSwarmWorker).toBeNull();
  expect(daemon.waker.swarm ?? null).toBeNull();
  expect(daemon.connections[0].swarmRest).toBeNull();
  expect(store.list).not.toHaveBeenCalled();
  expect(worktrees.cleanup).not.toHaveBeenCalled();
});
