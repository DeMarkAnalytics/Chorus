import type { ProjectTeamMember } from "@/types/project-agent-team";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isBuiltIn } from "./claude-code-builtins";

// Check raw lengths before normalization. Accept paths and scoped plugin names,
// but reject assignments, URLs and recognizable tokens in identifier fields.
const identifier = z.string().min(1).max(256)
  .regex(/^[^\p{Cc}=?#]+$/u)
  .refine(value => value.trim() === value && !value.includes("://") &&
    !/\b(?:cho_[\w-]{43}|sk-[\w-]{20,}|(?:github_pat_|xox[baprs]-|glpat-)[\w-]{20,}|gh[pousr]_[\w-]{20,}|Bearer\s)/i.test(value));
const capability = z.looseObject({
  type: z.enum(["skill", "workflow", "plugin", "mcp_server", "subagent", "hook", "setting", "tool"]),
  name: identifier,
  source: identifier.describe('Use "builtin" for items that ship with the agent itself, otherwise the plugin or file identifier'),
}).refine(item => item.type !== "setting" || /^[\w.-]+$/.test(item.name));

// Include unknown collector fields in the byte budget, then discard them.
export const capabilityReport = z.looseObject({
  claude_code_version: identifier.max(64).regex(/^[\w.+-]+$/),
  items: z.array(capability).max(1000),
}).refine(report => Buffer.byteLength(JSON.stringify(report)) <= 1024 * 1024);

export async function reportCapabilities(agentUuid: string, report: z.infer<typeof capabilityReport>) {
  return prisma.$transaction(async tx => {
    // Serialize with deleteAgent's FOR UPDATE. Prisma relation mode has no FK.
    const [agent] = await tx.$queryRaw<{ uuid: string }[]>`
      SELECT uuid FROM "Agent" WHERE uuid = ${agentUuid} FOR UPDATE
    `;
    if (!agent) throw new Error("Agent no longer exists");
    const reportedAt = new Date();
    const items = report.items.map(({ type, name, source }) => ({ type, name, source }));
    const data = { claudeCodeVersion: report.claude_code_version, items, reportedAt };
    await tx.agentCapabilitySnapshot.upsert({
      where: { agentUuid }, create: { agentUuid, ...data }, update: data,
    });
    return { reportedAt };
  });
}

export async function readCapabilities(companyUuid: string, uuid: string) {
  const agent = await prisma.agent.findFirst({
    where: { companyUuid, uuid, builtInKind: null },
    select: { capabilitySnapshot: true },
  });
  if (!agent) return null;
  if (!agent.capabilitySnapshot) return { status: "not reported", reportedAt: null, items: null };
  return visibleCapabilities(agent.capabilitySnapshot);
}

export function visibleCapabilities(snapshot: { items: unknown; reportedAt: Date; claudeCodeVersion: string }) {
  const { items, reportedAt, claudeCodeVersion } = snapshot;
  const seen = new Set<string>();
  // A legacy or malformed report must not take down the company dashboard.
  const parsed = z.array(capability.strip()).safeParse(items);
  if (!parsed.success) return { status: "unavailable", reportedAt, items: null };
  const visible = parsed.data.filter(item => {
    if (isBuiltIn(claudeCodeVersion, item) || item.source === "builtin") return false;
    const key = JSON.stringify([item.type, item.name, item.source]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { status: "reported", reportedAt, items: visible };
}

// Count distinct names once, even when several plugins provide the same capability.
export async function rankByCapabilities(companyUuid: string, candidates: ProjectTeamMember[], text: string) {
  const agents = await prisma.agent.findMany({
    where: { companyUuid, builtInKind: null, uuid: { in: candidates.map(member => member.agentUuid) } },
    select: { uuid: true, capabilitySnapshot: true },
  });
  const matches = new Map<string, string[]>();
  const normalized = text.toLowerCase();
  let best = 0;
  for (const { uuid, capabilitySnapshot } of agents) {
    if (!capabilitySnapshot) continue;
    const names = new Map<string, string>();
    for (const { name, source } of z.array(capability.strip()).parse(capabilitySnapshot.items)) {
      // Ranking requires custom evidence even when no version baseline is available.
      if (source === "builtin") continue;
      const key = name.toLowerCase();
      if (names.has(key) || !normalized.includes(key)) continue;
      const literal = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, "u").test(normalized)) {
        names.set(key, name);
      }
    }
    matches.set(uuid, [...names.values()]);
    best = Math.max(best, names.size);
  }
  if (!best) return candidates;
  return candidates.flatMap(member => {
    const matchedCapabilities = matches.get(member.agentUuid);
    return matchedCapabilities?.length === best ? [{ ...member, matchedCapabilities }] : [];
  });
}
