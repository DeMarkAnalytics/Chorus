import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { NextRequest } from "next/server";
import pg from "pg";
import { expect, vi } from "vitest";
import type { z } from "zod";
import { assignedPermissions, computeAgentPermissions } from "@/lib/authz/permissions";
import { ALL_PERMISSIONS } from "@/lib/authz/types";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";
import { PrismaClient } from "../../../generated/prisma/client";
import type { DesignTarget } from "../link.service";

export async function migrationSql(): Promise<{ name: string; sql: string }[]> {
  const names = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
  return Promise.all(names.map(async (name) => ({ name, sql: await readFile(join("prisma/migrations", name, "migration.sql"), "utf8") })));
}

/** The real Prisma engine on an in-memory PostgreSQL with every migration applied. `onQuery` runs for each query. */
export async function startDatabase(onQuery?: () => void) {
  const database = new PGlite();
  for (const { sql } of await migrationSql()) await database.exec(sql);
  const directory = await mkdtemp(join(tmpdir(), "chorus-design-db-"));
  const server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  const pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
  const client = new PrismaClient({ adapter: new PrismaPg(pool), log: [{ emit: "event", level: "query" }] });
  if (onQuery) client.$on("query", onQuery);
  const db: PrismaClient = client;
  const stop = async () => {
    await db.$disconnect();
    await pool.end();
    await server.stop();
    await database.close();
    await rm(directory, { recursive: true, force: true });
  };
  return { db, stop };
}

/**
 * A new database on a real PostgreSQL server with every migration applied, dropped again by `stop`. Its pool
 * has several connections, so two calls can wait on each other's locks. `applicationName` is what
 * `countLockWaits` looks for.
 */
export async function startPostgresDatabase(databaseUrl: string, prefix: string, applicationName: string, onQuery?: () => void) {
  const name = `${prefix}_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.href, max: 6, application_name: applicationName });
  // DROP ... WITH (FORCE) can still find a connection that is closing.
  pool.on("error", () => {});
  const client = new PrismaClient({ adapter: new PrismaPg(pool), log: onQuery ? [{ emit: "event", level: "query" }] : [] });
  if (onQuery) client.$on("query", onQuery);
  const db: PrismaClient = client;
  const stop = async () => {
    await db.$disconnect();
    await pool.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  };
  try {
    for (const { sql } of await migrationSql()) await pool.query(sql);
  } catch (error) {
    await stop();
    throw error;
  }
  return { db, stop };
}

const LONG_TEXT = "Build the linked design; the builder follows the pinned snapshot. ".repeat(4);

/** A company with one private project, its admin, an outsider, and helpers to add the rest. */
export async function createWorld(db: PrismaClient) {
  const { uuid: companyUuid } = await db.company.create({ data: { name: "design" } });
  const newUser = async (name: string): Promise<UserAuthContext> => {
    const { uuid } = await db.user.create({ data: { companyUuid, oidcSub: `${name}-${companyUuid}`, name, designer: true } });
    return { type: "user", companyUuid, actorUuid: uuid, designer: true } as UserAuthContext;
  };
  const person = await newUser("person");
  const outsider = await newUser("outsider");
  const newProject = async (name: string) => {
    const { uuid } = await db.project.create({ data: { companyUuid, name, visibility: "private", createdByUuid: person.actorUuid } });
    await db.projectMember.create({ data: { companyUuid, projectUuid: uuid, userUuid: person.actorUuid, role: "admin" } });
    return uuid;
  };
  const projectUuid = await newProject("project");
  await db.designPluginConfig.create({ data: { companyUuid, providerId: "fake", enabled: true, config: {}, updatedByUuid: person.actorUuid } });

  /** `stored` defaults to what assigning these roles stores; pass [] for an agent that predates a preset change. */
  const newAgent = async (name: string, roles: string[], stored: string[] = assignedPermissions(roles)): Promise<AgentAuthContext> => {
    const { uuid } = await db.agent.create({ data: { companyUuid, ownerUuid: person.actorUuid, name, roles, permissions: stored } });
    return {
      type: "agent", companyUuid, actorUuid: uuid, ownerUuid: person.actorUuid, agentName: name,
      roles: roles as AgentAuthContext["roles"], permissions: [...computeAgentPermissions({ roles, permissions: stored, owner: { authType: "oidc", workspaceAdmin: false, designer: true } })],
    };
  };
  const newIdea = async (over: { includesUi?: boolean | null; includesUiSetByType?: string; title?: string; projectUuid?: string } = {}) =>
    (await db.idea.create({ data: {
      companyUuid, projectUuid, title: "Idea", status: "elaborated", elaborationStatus: "resolved", createdByUuid: person.actorUuid, ...over,
    } })).uuid;
  const newProposal = async (inputUuids: string[], over: { inputType?: string; status?: string; title?: string } = {}) =>
    (await db.proposal.create({ data: {
      companyUuid, projectUuid, title: "Proposal", inputType: "idea", inputUuids, createdByUuid: person.actorUuid, createdByType: "user",
      documentDrafts: [{ uuid: "d1", type: "prd", title: "PRD", content: LONG_TEXT }],
      taskDrafts: [{ uuid: "t1", title: "Build", description: "d", acceptanceCriteriaItems: [{ description: "works" }] }], ...over,
    } })).uuid;
  const newDocument = async (title: string, inProject = projectUuid) =>
    (await db.document.create({ data: { companyUuid, projectUuid: inProject, type: "spec", title, createdByUuid: person.actorUuid } })).uuid;
  const linkRow = (title: string, createdAt: Date) =>
    ({ companyUuid, projectUuid, providerId: "fake", externalId: title, kind: "frame", title, createdByUuid: person.actorUuid, createdAt });
  let minute = 0;
  /** A design link stored one minute after the one before it, so "newest" is never a tie unless a test asks for one. */
  const newLink = async (title: string, target: DesignTarget, over: Record<string, unknown> = {}) =>
    (await db.designLink.create({ data: { ...linkRow(title, new Date(Date.UTC(2026, 11, 1, 0, minute++))), ...target, ...over } })).uuid;
  /** `count` frame links in one insert, "Frame 0" the oldest, one second apart; `targetOf` says where each one is linked. */
  const newFrameLinks = (count: number, targetOf: (index: number) => DesignTarget) =>
    db.designLink.createMany({ data: Array.from({ length: count }, (_, index) => ({
      ...linkRow(`Frame ${index}`, new Date(Date.UTC(2026, 10, 1, 0, 0, index))), ...targetOf(index),
    })) });

  return { companyUuid, projectUuid, person, outsider, newProject, newAgent, newIdea, newProposal, newDocument, newLink, newFrameLinks };
}
export type World = Awaited<ReturnType<typeof createWorld>>;

/** An agent with every permission its owner, a designer, lets it have. */
export const adminAgent = (world: World) => world.newAgent("Admin", ["admin_agent"], [...ALL_PERMISSIONS]);

type RouteHandler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>;

export async function callRoute(handler: unknown, params: Record<string, string>, body?: unknown, method = "POST") {
  const request = new NextRequest("http://chorus.test/api", { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const response = await (handler as RouteHandler)(request, { params: Promise.resolve(params as never) });
  return { status: response.status, body: await response.json() };
}

type ToolHandler = (input: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;

/** Registers MCP tools on a stub server and returns a caller for them. */
export function mcpTools(register: (server: never) => void) {
  const handlers = new Map<string, ToolHandler>();
  register({
    registerTool: (name: string, { inputSchema }: { inputSchema: z.ZodType<Record<string, unknown>> }, handler: ToolHandler) => {
      handlers.set(name, (input) => handler(inputSchema.parse(input)));
    },
  } as never);
  const call = async (name: string, input: Record<string, unknown>) => {
    const { content, isError } = await handlers.get(name)!(input);
    return { isError: isError ?? false, text: content[0].text };
  };
  return { names: [...handlers.keys()], call };
}

/** How many connections of this application name wait for a database lock. */
export const countLockWaits = async (db: PrismaClient, app: string) =>
  (await db.$queryRaw<unknown[]>`SELECT pid FROM pg_stat_activity WHERE application_name = ${app} AND wait_event_type = 'Lock'`).length;

/** A query as `pauseAtQuery` sees it. `sql` is set for raw queries only. */
export type QueryCall = { model?: string; operation: string; sql: string };
export type PausePoint = { before?: (call: QueryCall) => boolean; after?: (call: QueryCall) => boolean };
export const isOperation = (model: string, name: string) => (call: QueryCall) => call.model === model && call.operation === name;
export const lockOf = (table: string) => ({ sql }: QueryCall) => new RegExp(`FROM "${table}"[\\s\\S]*FOR UPDATE`).test(sql);

/** A client that stops once, at the first matching query, until `resume` is called. `reached` resolves when it stops. */
export function pauseAtQuery(db: PrismaClient, at: PausePoint) {
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let paused = false;
  const pause = async () => { paused = true; reached.resolve(); await resume.promise; };
  const client = db.$extends({ query: { $allOperations: async ({ model, operation, args, query }) => {
    const call = { model, operation, sql: model ? "" : String((args as unknown as { sql?: string }).sql ?? "") };
    if (!paused && at.before?.(call)) await pause();
    const result = await query(args);
    if (!paused && at.after?.(call)) await pause();
    return result;
  } } });
  return { client, reached: reached.promise, resume: resume.resolve };
}

/** Starts the second operation while the first is paused, and resumes once the second waits for a database lock. */
export async function overlapOnLock<T, U>(
  waitingOnLock: () => Promise<number>,
  paused: Promise<void>,
  resume: () => void,
  first: Promise<T>,
  startSecond: () => Promise<U>,
) {
  const firstResult = first.then((value) => ({ value }), (error: unknown) => ({ error }));
  let secondResult: Promise<{ value: U } | { error: unknown }>;
  try {
    await Promise.race([paused, firstResult.then(() => { throw new Error("First operation did not reach its pause"); })]);
    secondResult = startSecond().then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.waitFor(async () => expect(await waitingOnLock()).toBe(1), { timeout: 2_000 });
  } finally {
    resume();
  }
  return Promise.all([firstResult, secondResult]);
}

type Settled = { value?: unknown; error?: unknown };
const settle = (call: Promise<unknown>): Promise<Settled> => call.then((value) => ({ value }), (error: unknown) => ({ error }));

/**
 * Pauses `first` at a query, starts `second`, and lets `first` go on once `second` has ended or waits for a lock.
 * `use` sets the client that the services get.
 */
export async function overlapCalls(
  db: PrismaClient, app: string, use: (client: unknown) => void,
  first: () => Promise<unknown>, at: PausePoint, second: () => Promise<unknown>,
): Promise<[Settled, Settled]> {
  const { client, reached, resume } = pauseAtQuery(db, at);
  use(client);
  const firstResult = settle(first());
  try {
    await Promise.race([reached, firstResult.then((result) => { throw new Error("The first call did not reach its pause", { cause: result.error }); })]);
    use(db);
    let ended = false;
    const secondResult = settle(second()).finally(() => { ended = true; });
    await vi.waitFor(async () => expect(ended || await countLockWaits(db, app) > 0).toBe(true), { timeout: 5_000 });
    resume();
    return await Promise.all([firstResult, secondResult]);
  } finally {
    resume();
  }
}
