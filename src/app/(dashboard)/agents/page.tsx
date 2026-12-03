"use client";

import { useAuth } from "@/contexts/auth-context";
import { AgentsDashboard } from "./agents-dashboard";

export default function AgentsPage() {
  const { user, loading, canViewAgentDashboard } = useAuth();
  return (
    <AgentsDashboard
      key={`${user?.uuid ?? ""}:${canViewAgentDashboard}`}
      canViewAgents={canViewAgentDashboard}
      checkingAccess={loading}
    />
  );
}
