// Use the isolated PostgreSQL database configured by the repository's test workflow.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv, promisify } from "node:util";
import { NextRequest } from "next/server";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
import { POST } from "@/app/api/mcp/route";
import { generateApiKey, hashApiKey, validateApiKey } from "@/lib/api-key";
import { getAuthContext } from "@/lib/auth";
import { createSseAuthGate } from "@/lib/sse-auth";
import { streamCredential, validateStreamCredential } from "@/lib/stream-credentials";
import { listApiKeys, syncApiKeyNames } from "../agent.service";
import { isOperation, overlapCalls } from "../design-plugins/__tests__/design-database-kit";
import { rotateAgentKey } from "../api-key-rotation.service";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
const broadcast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-access-events", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/account-access-events")>();
  return { publishAccountAccessChanged: broadcast.mockImplementation(actual.publishAccountAccessChanged) };
});
const logs = vi.hoisted(() => ({
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ default: { ...logs, child: () => logs } }));

const url = process.env.RESEARCH_DATABASE_URL;

describe.skipIf(!url)("agent key rotation on PostgreSQL", () => {
  const appName = `api-key-rotation-${randomUUID()}`;
  let db: PrismaClient;
  let pool: pg.Pool;
  let companyUuid: string;
  let agentUuid: string;
  let oldKeyUuid: string;
  let oldKey: string;

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url, application_name: appName });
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

  it.each(["daemon", "dotenv"])("persists rotation from the CLI and authenticates a new process via %s", async (source) => {
    const dir = await mkdtemp(join(tmpdir(), "chorus-rotate-e2e-"));
    const run = promisify(execFile);
    const server = createServer(async (req, res) => {
      if (req.method !== "POST" || req.url !== "/api/mcp") {
        res.writeHead(405).end();
        return;
      }
      try {
        const body = [];
        for await (const chunk of req) body.push(chunk);
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const response = await POST(new NextRequest("http://localhost/api/mcp", {
          method: "POST",
          headers,
          body: Buffer.concat(body).toString(),
        }));
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        res.writeHead(500).end();
      }
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject).listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP address");
      const localUrl = `http://127.0.0.1:${address.port}`;
      const configPath = join(dir, "daemon.json");
      const dotenvPath = join(dir, ".env");
      const targetPath = source === "daemon" ? configPath : dotenvPath;
      const dotenv = (key: string) => `CHORUS_URL=${localUrl}\nCHORUS_API_KEY=${key}\nUNCHANGED=value\n`;
      const opts = {
        timeout: 10_000,
        env: { NODE_ENV: "test" as const, HOME: dir, CHORUS_DAEMON_CONFIG_PATH: configPath },
      };

      if (source === "daemon") {
        await writeFile(configPath, JSON.stringify({ agents: [{ agentUuid, url: localUrl, apiKey: oldKey }] }));
      } else {
        const invalidKey = generateApiKey().key;
        const original = dotenv(invalidKey);
        await writeFile(dotenvPath, original);
        await expect(run(process.execPath, ["chorus.mjs", "agents", "rotate-key", "--env-file", dotenvPath], {
          ...opts,
          env: { ...opts.env, CHORUS_URL: localUrl, CHORUS_API_KEY: invalidKey },
        })).rejects.toMatchObject({ code: 1, stdout: "" });
        expect(await readFile(dotenvPath, "utf8")).toBe(original);
        await writeFile(dotenvPath, dotenv(oldKey));
      }

      const args = source === "daemon" ? [] : ["--env-file", dotenvPath];
      const rotation = await run(process.execPath, ["chorus.mjs", "agents", "rotate-key", ...args], {
        ...opts,
        env: { ...opts.env, CHORUS_URL: localUrl, CHORUS_API_KEY: oldKey },
      });
      const previous = await db.apiKey.findUniqueOrThrow({ where: { uuid: oldKeyUuid } });
      expect(rotation.stdout).toBe(`${await realpath(targetPath)}\n${previous.graceUntil?.toISOString()}\n`);
      expect(rotation.stderr).toBe("");
      expect((await stat(targetPath)).mode & 0o777).toBe(0o600);
      const raw = await readFile(targetPath, "utf8");
      const newKey = source === "daemon" ? JSON.parse(raw).agents[0].apiKey : parseEnv(raw).CHORUS_API_KEY;
      expect(typeof newKey).toBe("string");
      expect(newKey).not.toBe(oldKey);
      await db.apiKey.update({ where: { uuid: oldKeyUuid }, data: { graceUntil: new Date(0) } });
      expect((await authenticate(oldKey)).valid).toBe(false);
      const freshArgs = source === "daemon" ? [] : [`--env-file=${dotenvPath}`];
      const fresh = await run(process.execPath, [...freshArgs, "chorus.mjs", "mcp", "whoami"], opts);
      expect(fresh.stdout.trim()).toBe(agentUuid);
      expect(fresh.stderr).not.toContain(newKey);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  }, 45_000);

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

  it("keeps the Settings agent card when only a grace key remains and avoids duplicates when a replacement exists", async () => {
    const otherAgent = await db.agent.create({ data: { companyUuid, name: "Other agent", roles: [] } });
    const { hash, prefix } = generateApiKey();
    await db.apiKey.create({
      data: { companyUuid, agentUuid: otherAgent.uuid, keyHash: hash, keyPrefix: prefix, createdAt: new Date(0) },
    });
    expect(await rotateAgentKey(companyUuid, agentUuid, oldKeyUuid)).not.toBeNull();

    const settings = await listApiKeys(companyUuid, 0, 2, {}, { preferCurrentKeys: true });
    expect(settings.total).toBe(2);
    expect(settings.apiKeys.map(row => row.agentUuid)).toEqual([agentUuid, otherAgent.uuid]);
    expect((await listApiKeys(companyUuid, 0, 3, {})).apiKeys.map(row => row.uuid)).toContain(oldKeyUuid);

    const replacement = settings.apiKeys.find(row => row.agentUuid === agentUuid)!;
    await db.apiKey.update({ where: { uuid: replacement.uuid }, data: { revokedAt: new Date() } });
    const afterRevocation = await listApiKeys(companyUuid, 0, 2, {}, { preferCurrentKeys: true });
    expect(afterRevocation.total).toBe(2);
    expect(afterRevocation.apiKeys.map(row => row.uuid)).toContain(oldKeyUuid);
    expect((await authenticate(oldKey)).valid).toBe(true);
  });

  it("renames the replacement when name sync overlaps rotation", async () => {
    const actorUuid = randomUUID();
    const auth = { type: "user" as const, companyUuid, actorUuid, localAuthEnabled: true };
    await db.agent.update({ where: { uuid: agentUuid }, data: { name: "New name", ownerUuid: actorUuid } });

    const [rotation, rename] = await overlapCalls(
      db, appName, client => { state.db = client; },
      () => rotateAgentKey(companyUuid, agentUuid, oldKeyUuid),
      { before: isOperation("ApiKey", "create") },
      () => syncApiKeyNames(auth, agentUuid, "New name"),
    );
    expect(rotation.error).toBeUndefined();
    expect(rename.error).toBeUndefined();
    expect(rotation.value).not.toBeNull();
    const replacement = await db.apiKey.findFirstOrThrow({ where: { agentUuid, graceUntil: null } });
    expect(replacement.name).toBe("New name");
  });

  it("refreshes an open stream on rotation and closes it when the grace key is revoked", async () => {
    const request = new NextRequest("http://localhost/api/events", {
      headers: { authorization: `Bearer ${oldKey}` },
    });
    const auth = await getAuthContext(request, { trackUsage: false });
    expect(auth?.type).toBe("agent");
    const credential = streamCredential(auth!);
    expect(credential).toMatchObject({ kind: "key", keyUuid: oldKeyUuid, expiresAt: undefined });
    const enqueue = vi.fn();
    const controller = { enqueue, close: vi.fn(), error: vi.fn(), desiredSize: 1 };
    const gate = createSseAuthGate(request, auth!, controller, vi.fn());

    try {
      await gate.send("before rotation");
      expect(enqueue).toHaveBeenCalledTimes(1);

      const rotation = (await rotateAgentKey(companyUuid, agentUuid, oldKeyUuid))!;
      await gate.send("during grace");
      expect(credential?.expiresAt).toBe(Date.parse(rotation.expiresOldKeyAt));
      expect(enqueue).toHaveBeenCalledTimes(2);

      const replacement = await authenticate(rotation.apiKey);
      expect(await rotateAgentKey(companyUuid, agentUuid, replacement.apiKey!.uuid)).not.toBeNull();
      await gate.send("after revocation");
      expect(gate.closed).toBe(true);
      expect(enqueue).toHaveBeenCalledTimes(2);
    } finally {
      gate.close();
    }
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
