import { canViewAgentsPage } from "./access";
import { AgentsDashboard } from "./agents-dashboard";

export default async function AgentsPage() {
  return <AgentsDashboard canViewAgents={await canViewAgentsPage()} />;
}
