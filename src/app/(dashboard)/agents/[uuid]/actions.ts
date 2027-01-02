"use server";

import { getServerAuthContext } from "@/lib/auth-server";
import { viewableAgents } from "@/lib/agent-management";
import { prisma } from "@/lib/prisma";
import { canManageAgent } from "@/services/agent.service";
import {
  clearAgentLimit, getEffectiveLimit, isSessionLimitAdmin, setAgentLimit, setCompanyDefault, type SessionLimit,
} from "@/services/session-limit.service";

type Change = { kind: "clear" } | { kind: "agent" | "company"; value: SessionLimit };

export async function sessionLimits(uuid: string, change?: Change) {
  const auth = await getServerAuthContext();
  if (!auth || typeof uuid !== "string") return null;
  const { companyUuid } = auth;
  const [agent, editable] = await Promise.all([
    prisma.agent.findFirst({
      where: { uuid, ...viewableAgents(auth) },
      select: { name: true },
    }),
    canManageAgent(auth, uuid),
  ]);
  if (!agent) return null;

  const companyEditable = isSessionLimitAdmin(auth);
  switch (change?.kind) {
    case undefined: break;
    case "clear":
      if (!editable) return null;
      await clearAgentLimit(auth, uuid);
      break;
    case "agent":
      if (!editable) return null;
      await setAgentLimit(auth, uuid, change.value);
      break;
    case "company":
      if (!companyEditable) return null;
      await setCompanyDefault(auth, change.value);
      break;
    default: return null;
  }

  // Each limit is null for someone who may not change it.
  const [effective, company] = await Promise.all([
    editable ? getEffectiveLimit(companyUuid, uuid) : null,
    companyEditable ? getEffectiveLimit(companyUuid, null) : null,
  ]);
  return { name: agent.name, effective, company };
}
