"use server";

import { getServerAuthContext } from "@/lib/auth-server";
import { prisma } from "@/lib/prisma";
import {
  canChangeAgentLimit, clearAgentLimit, getEffectiveLimit, isSessionLimitAdmin, setAgentLimit, setCompanyDefault, type SessionLimit,
} from "@/services/session-limit.service";

type Change = { kind: "clear" } | { kind: "agent" | "company"; value: SessionLimit };

export async function sessionLimits(uuid: string, change?: Change) {
  const auth = await getServerAuthContext();
  if (!auth || typeof uuid !== "string") return null;
  const { companyUuid } = auth;
  const agent = await prisma.agent.findFirst({
    where: { uuid, companyUuid, builtInKind: null },
    select: { name: true },
  });
  if (!agent) return null;

  const editable = await canChangeAgentLimit(auth, uuid);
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

  return {
    name: agent.name, editable,
    effective: await getEffectiveLimit(companyUuid, uuid),
    company: companyEditable ? await getEffectiveLimit(companyUuid, null) : null,
  };
}
