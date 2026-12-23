// The length limit on posts that go to admin's Slack DM, through the real tools, route, services and relay.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth,
}));

import { POST } from "@/app/api/comments/route";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerPublicTools } from "@/mcp/tools/public";
import { adminAgent, callRoute, createWorld, mcpTools, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import type { AgentAuthContext } from "@/types/auth";
import { drainAdminRelays } from "../admin-relay";
import { slackSettingsFromValues } from "../config/slack-config";
import type { ExternalChannelProvider, SendRequest } from "../provider";
import { applySlackSettings, resetSlackSettings } from "../slack-settings";

const LIMIT = 1_500;
const LINK = /<https:\/\/chorus\.test\/projects\/[^|]+\|Read the full post in Chorus>/;

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let world: World;
let agent: AgentAuthContext;
let tools: ReturnType<typeof mcpTools>;
let taskUuid: string;
let mention: string;
let sent: SendRequest[];

/** A post whose visible text has exactly this length. */
const post = (length: number) => `${mention} ${"x".repeat(length - "@person ".length)}`;
const setLimit = (maxMessageLength?: number) =>
  applySlackSettings(slackSettingsFromValues({ enabled: true, adminUserId: "UADMIN", maxMessageLength }));
const saved = async () => ({
  comments: await db.comment.count(), relays: await db.externalAdminRelay.count(), activities: await db.activity.count({ where: { targetUuid: taskUuid } }),
  status: (await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } })).status,
});
const NOTHING = { comments: 0, relays: 0, activities: 0, status: "assigned" };

async function relay() {
  const provider = {
    id: "slack", openDirectMessage: async () => "DADMIN", subscribe: async () => {},
    send: async (request: SendRequest) => { sent.push(request); return { channel: "DADMIN", ts: `${Math.floor(Date.now() / 1000)}.${String(sent.length).padStart(6, "0")}` }; },
  } as unknown as ExternalChannelProvider;
  await drainAdminRelays(provider, () => true);
  return sent.map(({ text }) => text);
}

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  world = await createWorld(db);
  agent = await adminAgent(world);
  state.auth = agent;
  await db.user.update({ where: { uuid: world.person.actorUuid }, data: { workspaceAdmin: true } });
  await db.externalUserIdentity.create({
    data: { provider: "slack", companyUuid: world.companyUuid, userUuid: world.person.actorUuid, externalUser: "UADMIN" },
  });
  mention = `@[person](user:${world.person.actorUuid})`;
  tools = mcpTools((server) => { registerDeveloperTools(server, agent); registerPublicTools(server, agent); });
}, 60_000);
afterAll(() => stop?.());

beforeEach(async () => {
  vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", world.companyUuid);
  vi.stubEnv("NEXTAUTH_URL", "https://chorus.test");
  setLimit();
  sent = [];
  for (const table of ["externalAdminRelay", "externalAdminThread", "externalPost", "mention", "notification", "activity", "comment"] as const) {
    await (db[table] as typeof db.comment).deleteMany();
  }
  ({ uuid: taskUuid } = await db.task.create({ data: {
    companyUuid: world.companyUuid, projectUuid: world.projectUuid, title: "Task", status: "assigned",
    assigneeType: "agent", assigneeUuid: agent.actorUuid, createdByUuid: agent.actorUuid,
  } }));
});
afterEach(() => { resetSlackSettings(); vi.unstubAllEnvs(); });

const comment = (input: Record<string, unknown>) => tools.call("chorus_add_comment", { targetType: "task", targetUuid: taskUuid, ...input });
const report = (input: Record<string, unknown>) => tools.call("chorus_report_work", { taskUuid, status: "in_progress", ...input });

describe("chorus_add_comment", () => {
  it("queues a post at the limit and says how long it is", async () => {
    const result = await comment({ content: post(LIMIT) });
    expect(JSON.parse(result.text).slack).toEqual({ queued: true, length: LIMIT, limit: LIMIT, changes: [] });
    expect(await relay()).toEqual([expect.not.stringMatching(LINK)]);
  });

  it("refuses one character more, says how to fix it, and saves nothing", async () => {
    await expect(comment({ content: post(LIMIT + 1) })).rejects.toThrow(/1,501 characters, and the limit is 1,500\. Nothing was saved.*`slackText`/);
    expect(await saved()).toEqual(NOTHING);
  });

  it("sends the short version with a link, and keeps the full post in Chorus", async () => {
    const content = post(LIMIT + 1);
    const result = await comment({ content, slackText: "**Short** version" });
    expect(JSON.parse(result.text).slack).toEqual({ queued: true, length: 13, limit: LIMIT, changes: [] });
    expect(await db.comment.findFirstOrThrow()).toMatchObject({ content });
    const [text] = await relay();
    expect(text).toMatch(/\*Short\* version\n\n</);
    expect(text).toMatch(LINK);
    expect(text).not.toContain("xxx");
  });

  it("refuses a short version that is too long itself", async () => {
    await expect(comment({ content: post(LIMIT + 1), slackText: "y".repeat(LIMIT + 1) })).rejects.toThrow(/1,501/);
    expect(await saved()).toEqual(NOTHING);
  });

  it("never checks a post that doesn't go to Slack", async () => {
    const long = "x".repeat(LIMIT * 3);
    expect(JSON.parse((await comment({ content: long })).text)).not.toHaveProperty("slack");
    expect(JSON.parse((await comment({ content: long, slackText: "Short" })).text).slack).toEqual({ queued: false });
    applySlackSettings(slackSettingsFromValues({ enabled: false }));
    expect((await comment({ content: post(LIMIT + 1) })).isError).toBe(false);
    expect(await db.externalAdminRelay.count()).toBe(0);
  });

  it("replaces a table Slack can't show with a link, and says so", async () => {
    const row = (cell: string) => `|${` ${cell} |`.repeat(21)}`;
    const result = await comment({ content: `${mention} See:\n\n${[row("h"), row("---"), row("c")].join("\n")}` });
    expect(JSON.parse(result.text).slack.changes).toEqual(["Table with 21 columns replaced with a link"]);
    expect((await relay())[0]).toMatch(/Table with 21 columns: <https:\/\/chorus\.test\/projects\/[^|]+\|open in Chorus>/);
  });

  it("measures a post without the table it replaces", async () => {
    const rows = Array.from({ length: 150 }, (_, index) => `| row ${index} | some text |`);
    const result = await comment({ content: `${mention} See:\n\n| a | b |\n| --- | --- |\n${rows.join("\n")}` });
    expect(JSON.parse(result.text).slack).toMatchObject({ queued: true, changes: ["Table with 151 rows replaced with a link"] });
    expect((await relay())[0]).toContain("Table with 151 rows: <https://chorus.test/");
  });

  it("follows a changed limit without a restart, and shortens what was already queued", async () => {
    const paragraph = "word ".repeat(110).trim();
    await comment({ content: `${mention} ${paragraph}\n\n${paragraph}` });
    setLimit(600);
    await expect(comment({ content: post(601) })).rejects.toThrow(/limit is 600/);
    const [text] = await relay();
    expect(text).toMatch(LINK);
    expect(text.match(/word word/g)!.length).toBeLessThan(60);
  });
});

describe("chorus_report_work", () => {
  it("refuses a long report before it changes the task's status", async () => {
    await expect(report({ report: post(LIMIT + 1) })).rejects.toThrow(/Nothing was saved or changed/);
    expect(await saved()).toEqual(NOTHING);
  });

  it("changes the status and queues the short version", async () => {
    const result = await report({ report: post(LIMIT + 1), slackText: "Short" });
    expect(result.text).toContain('"queued":true,"length":5,"limit":1500');
    expect(await saved()).toEqual({ comments: 1, relays: 1, activities: expect.any(Number), status: "in_progress" });
  });
});

describe("POST /api/comments", () => {
  const send = (body: Record<string, unknown>) => callRoute(POST, {}, { targetType: "task", targetUuid: taskUuid, ...body });

  it("returns the refusal as a validation error", async () => {
    const { status, body } = await send({ content: post(LIMIT + 1) });
    expect(status).toBe(422);
    expect(body.error).toMatchObject({ code: "VALIDATION_ERROR", message: expect.stringContaining("1,501"), details: { length: 1501, limit: LIMIT } });
    expect(await saved()).toEqual(NOTHING);
  });

  it("accepts a short version, and refuses a blank one or one that is not text", async () => {
    expect((await send({ content: post(LIMIT + 1), slackText: "Short" })).body.data.slack).toMatchObject({ queued: true, length: 5 });
    for (const slackText of [" ", 5, null]) expect((await send({ content: "x", slackText })).status).toBe(422);
  });
});

describe("chorus_request_review", () => {
  it("tells the agent to shorten the note, and requests nothing", async () => {
    const reviewer = await world.newAgent("Reviewer", ["admin_agent"]);
    const ideaUuid = await world.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: agent.actorUuid } });
    await expect(tools.call("chorus_request_review", {
      targetType: "idea", targetUuid: ideaUuid, reviewerUuid: reviewer.actorUuid, round: 1, note: post(LIMIT),
    })).rejects.toThrow(/no review was requested\. Shorten `note`, or remove the mention of admin/);
    expect(await db.comment.count()).toBe(0);
  });
});
