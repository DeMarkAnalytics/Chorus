"use client";

import { useAuth } from "@/contexts/auth-context";
import { SchedulesDashboard } from "./schedules-dashboard";

export default function SchedulesPage() {
  const { user, loading, canViewAgentDashboard, refreshSession } = useAuth();

  return (
    <SchedulesDashboard
      key={`${user?.uuid ?? ""}:${canViewAgentDashboard === false}`}
      canViewSchedules={!loading && canViewAgentDashboard !== false}
      checkingAccess={loading}
      refreshSession={refreshSession}
    />
  );
}
