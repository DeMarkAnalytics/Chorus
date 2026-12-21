import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isBuiltIn } from "./claude-code-builtins";

const identifier = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const capability = z.object({
  type: z.enum(["skill", "workflow", "plugin", "mcp_server", "subagent", "hook", "setting", "tool"]),
  name: identifier,
  source: identifier.describe('Use "builtin" for Claude Code, otherwise the plugin or file identifier'),
});

// Bound snapshot size independently of check-in. Strip unrecognized fields.
export const capabilityReport = z.object({
  claude_code_version: identifier.max(64),
  items: z.array(capability).max(1000),
});

export async function reportCapabilities(agentUuid: string, report: z.infer<typeof capabilityReport>) {
  return prisma.$transaction(async tx => {
    // Serialize with deleteAgent's FOR UPDATE. Prisma relation mode has no FK.
    const [agent] = await tx.$queryRaw<{ uuid: string }[]>`
      SELECT uuid FROM "Agent" WHERE uuid = ${agentUuid} FOR UPDATE
    `;
    if (!agent) throw new Error("Agent no longer exists");
    const reportedAt = new Date();
    const data = { claudeCodeVersion: report.claude_code_version, items: report.items, reportedAt };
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
  const { items, reportedAt, claudeCodeVersion } = agent.capabilitySnapshot;
  const seen = new Set<string>();
  const visible = z.array(capability).parse(items).filter(item => {
    if (isBuiltIn(claudeCodeVersion, item)) return false;
    const key = JSON.stringify([item.type, item.name, item.source]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { status: "reported", reportedAt, items: visible };
}
