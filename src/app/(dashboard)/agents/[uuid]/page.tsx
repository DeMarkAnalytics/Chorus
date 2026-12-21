import { getServerAuthContext } from "@/lib/auth-server";
import { canViewAgentDashboard } from "@/lib/agent-dashboard-access";
import { readCapabilities } from "@/services/agent-capabilities.service";
import { CapabilityDetail } from "../capabilities";
import { notFound } from "next/navigation";
import { sessionLimits } from "./actions";
import { SessionLimits } from "./session-limits";

export default async function AgentPage({ params }: { params: Promise<{ uuid: string }> }) {
  const { uuid } = await params;
  const initial = await sessionLimits(uuid);
  if (!initial) notFound();
  const auth = await getServerAuthContext();
  const snapshot = auth && await canViewAgentDashboard(auth)
    ? await readCapabilities(auth.companyUuid, uuid)
    : null;
  return (
    <SessionLimits key={uuid} uuid={uuid} initial={initial}>
      {snapshot && <CapabilityDetail snapshot={snapshot} />}
    </SessionLimits>
  );
}
