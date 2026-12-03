"use client";

import { useEffect } from "react";
import { useAuth } from "@/contexts/auth-context";
import { AgentsDashboard } from "./agents-dashboard";

export default function AgentsPage() {
  const { user, loading, canViewAgentDashboard, refreshSession } = useAuth();

  useEffect(() => {
    if (!loading && canViewAgentDashboard === null) void refreshSession();
  }, [loading, canViewAgentDashboard, refreshSession]);

  return (
    <AgentsDashboard
      key={`${user?.uuid ?? ""}:${canViewAgentDashboard === false}`}
      canViewAgents={!loading && canViewAgentDashboard !== false}
      checkingAccess={loading}
      refreshSession={refreshSession}
    />
  );
}
