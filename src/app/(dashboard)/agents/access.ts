import { cache } from "react";
import { getServerAuthContext } from "@/lib/auth-server";
import { canViewAgentDashboard } from "@/lib/agent-dashboard-access";

export const canViewAgentsPage = cache(async () => {
  const auth = await getServerAuthContext();
  return auth !== null && canViewAgentDashboard(auth);
});
