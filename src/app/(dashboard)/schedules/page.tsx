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
  const { user, loading, sessionEnded, refreshSession } = useAuth();

  return (
    <SchedulesDashboard
      activeTab={tab === "at-jobs" ? "at-jobs" : "recurring"}
      onTabChange={(value) => {
        const url = new URL(window.location.href);
        if (value === "at-jobs") url.searchParams.set("tab", value);
        else url.searchParams.delete("tab");
        window.history.replaceState(null, "", url);
      }}
      key={user?.uuid ?? ""}
      checkingAccess={loading || sessionEnded}
      refreshSession={refreshSession}
    />
  );
}
