"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/contexts/auth-context";
import { SchedulesDashboard } from "./schedules-dashboard";

export default function SchedulesPage() {
  return <Suspense><Dashboard /></Suspense>;
}

function Dashboard() {
  const tab = useSearchParams()?.get("tab");
  const { user, loading, canViewAgentDashboard, refreshSession } = useAuth();

  return (
    <SchedulesDashboard
      initialAtJobs={tab === "at-jobs"}
      key={`${tab}:${user?.uuid ?? ""}:${canViewAgentDashboard === false}`}
      canViewSchedules={!loading && canViewAgentDashboard !== false}
      checkingAccess={loading}
      refreshSession={refreshSession}
    />
  );
}
