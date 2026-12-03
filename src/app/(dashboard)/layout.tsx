import DashboardLayout from "./dashboard-layout";
import { canViewAgentsPage } from "./agents/access";

export default async function Layout({ children }: { children: React.ReactNode }) {
  return <DashboardLayout canViewAgents={await canViewAgentsPage()}>{children}</DashboardLayout>;
}
