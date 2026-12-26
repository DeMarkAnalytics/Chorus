// Use the isolated PostgreSQL database configured by the repository's test workflow.
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
import { POST } from "@/app/api/mcp/route";
import { generateApiKey, hashApiKey, validateApiKey } from "@/lib/api-key";
import { validateStreamCredential } from "@/lib/stream-credentials";
import { listApiKeys } from "../agent.service";
import { rotateAgentKey } from "../api-key-rotation.service";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const broadcast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-access-events", () => ({ publishAccountAccessChanged: broadcast }));
const logs = vi.hoisted(() => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ default: { ...logs, child: () => logs } }));

const url = process.env.RESEARCH_DATABASE_URL;

describe.skipIf(!url)("agent key rotation on PostgreSQL", () => {
  let db: PrismaClient;
  let pool: pg.Pool;
  let companyUuid: string;
  let agentUuid: string;
  let oldKeyUuid: string;
  let oldKey: string;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const company = await db.company.create({ data: { name: `Rotation ${randomUUID()}` } });
    companyUuid = company.uuid;
    const agent = await db.agent.create({ data: { companyUuid, name: "Rotating agent", roles: [] } });
    agentUuid = agent.uuid;
    const { key, hash, prefix } = generateApiKey();
    oldKey = key;
    const row = await db.apiKey.create({
      data: { companyUuid, agentUuid, name: "Daemon", keyHash: hash, keyPrefix: prefix },
    });
    oldKeyUuid = row.uuid;
  });

  afterEach(async () => {
    await db.apiKeyRotationAudit.deleteMany({ where: { companyUuid } });
    await db.apiKey.deleteMany({ where: { companyUuid } });
    await db.agent.deleteMany({ where: { companyUuid } });
    await db.company.deleteMany({ where: { uuid: companyUuid } });
  });

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
  });

  const authenticate = (key: string) => validateApiKey(key, { trackUsage: false });

  function mcp(key: string, method: string, params?: object) {
    return POST(new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
  }

  async function callRotation(key: string, args = {}) {
    const response = await mcp(key, "tools/call", { name: "chorus_rotate_api_key", arguments: args });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const raw = await response.text();
    const data = raw.startsWith("{") ? raw : raw.split("\n").find(line => line.startsWith("data: "))?.slice(6);
    return JSON.parse(data ?? "{}").result;
  }

  it("rotates the bearer key over MCP and returns the secret only on success", async () => {
    const response = await callRotation(oldKey);
    expect(response.isError).toBeFalsy();
    const result = JSON.parse(response.content[0].text);
    expect(Object.keys(result).sort()).toEqual(["apiKey", "expiresOldKeyAt"]);

    const old = await db.apiKey.findUniqueOrThrow({ where: { uuid: oldKeyUuid } });
    const replacement = await db.apiKey.findUniqueOrThrow({ where: { keyHash: hashApiKey(result.apiKey) } });
    const audit = await db.apiKeyRotationAudit.findMany({ where: { companyUuid } });
    expect(audit).toEqual([expect.objectContaining({ agentUuid, oldKeyUuid, newKeyUuid: replacement.uuid })]);
    expect(old.graceUntil?.toISOString()).toBe(result.expiresOldKeyAt);
    expect(old.graceUntil!.getTime() - audit[0].createdAt.getTime()).toBe(5 * 60 * 1000);
    expect(replacement).toMatchObject({ companyUuid, agentUuid, name: "Daemon", graceUntil: null });
    expect((await authenticate(result.apiKey)).valid).toBe(true);
    expect((await authenticate(oldKey)).valid).toBe(true);

    // The old bearer cannot rotate by injecting the replacement UUID as a tool argument.
    const second = await callRotation(oldKey, { keyUuid: replacement.uuid });
    expect(second.isError).toBe(true);
    expect(await db.apiKey.count({ where: { agentUuid } })).toBe(2);
    const logged = JSON.stringify(Object.values(logs).map(log => log.mock.calls));
    for (const output of [logged, JSON.stringify(audit), JSON.stringify(second), JSON.stringify(replacement)]) {
      expect(output).not.toContain(result.apiKey);
      expect(output).not.toContain(oldKey);
    }
  });

  it("rejects a grace key at its deadline in MCP and stream authentication", async () => {
    const rotation = await rotateAgentKey(companyUuid, agentUuid, oldKeyUuid);
    expect(rotation).not.toBeNull();
    const credential = { kind: "key" as const, keyUuid: oldKeyUuid, expiresAt: undefined };
    const auth = { type: "agent" as const, companyUuid, actorUuid: agentUuid, permissions: [] };
    expect(await validateStreamCredential(auth, credential)).toBe(true);
    expect(credential.expiresAt).toBe(Date.parse(rotation!.expiresOldKeyAt));
    expect((await listApiKeys(companyUuid, 0, 1, { uuid: agentUuid })).total).toBe(2);
    await db.apiKey.update({ where: { uuid: oldKeyUuid }, data: { graceUntil: new Date() } });
    expect((await authenticate(oldKey)).valid).toBe(false);
    expect(await validateStreamCredential(auth, credential)).toBe(false);
    expect((await mcp(oldKey, "tools/list")).status).toBe(401);
    const listed = await listApiKeys(companyUuid, 0, 1, { uuid: agentUuid });
    expect(listed.total).toBe(1);
    expect(listed.apiKeys[0].uuid).not.toBe(oldKeyUuid);
  });

  it("revokes the oldest grace key on a second rotation", async () => {
    const first = await rotateAgentKey(companyUuid, agentUuid, oldKeyUuid);
    const middle = await authenticate(first!.apiKey);
    const second = await rotateAgentKey(companyUuid, agentUuid, middle.apiKey!.uuid);
    expect((await authenticate(second!.apiKey)).valid).toBe(true);
    expect((await authenticate(first!.apiKey)).valid).toBe(true);
    expect((await authenticate(oldKey)).valid).toBe(false);
    expect((await db.apiKey.findUniqueOrThrow({ where: { uuid: oldKeyUuid } })).revokedAt).toBeInstanceOf(Date);
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it.each(["expiresAt", "revokedAt", "graceUntil"] as const)("rejects a key with %s in the past", async field => {
    await db.apiKey.update({ where: { uuid: oldKeyUuid }, data: { [field]: new Date(0) } });
    expect(await rotateAgentKey(companyUuid, agentUuid, oldKeyUuid)).toBeNull();
    expect(await db.apiKey.count({ where: { agentUuid } })).toBe(1);
    expect(await db.apiKeyRotationAudit.count({ where: { companyUuid } })).toBe(0);
  });

  it("preserves the original expiration and caps grace at that time", async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    await db.apiKey.update({ where: { uuid: oldKeyUuid }, data: { expiresAt } });
    const result = await rotateAgentKey(companyUuid, agentUuid, oldKeyUuid);
    expect(result?.expiresOldKeyAt).toBe(expiresAt.toISOString());
    expect(await db.apiKey.count({ where: { agentUuid, expiresAt } })).toBe(2);
  });

  it("commits exactly one replacement and audit for concurrent calls with the same key", async () => {
    const attempts = await Promise.all([
      rotateAgentKey(companyUuid, agentUuid, oldKeyUuid),
      rotateAgentKey(companyUuid, agentUuid, oldKeyUuid),
    ]);
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await db.apiKey.count({ where: { agentUuid } })).toBe(2);
    expect(await db.apiKeyRotationAudit.count({ where: { companyUuid, oldKeyUuid } })).toBe(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});
