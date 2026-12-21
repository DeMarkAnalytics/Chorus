import { notFound } from "next/navigation";
import { sessionLimits } from "./actions";
import { SessionLimits } from "./session-limits";

export default async function AgentPage({ params }: { params: Promise<{ uuid: string }> }) {
  const { uuid } = await params;
  const initial = await sessionLimits(uuid);
  if (!initial) notFound();
  return <SessionLimits key={uuid} uuid={uuid} initial={initial} />;
}
