import type { PublishedSessionActivityEvent, SessionActivityEvent } from "@/services/daemon-session.service";

/** The activity as one subscriber may see it: the connection only when they can open the session. */
export function projectSessionActivity(
  auth: { type: string; actorUuid: string },
  { agentOwnerUuid, ...activity }: PublishedSessionActivityEvent,
): SessionActivityEvent {
  const canOpen = (auth.type === "agent" ? activity.agentUuid : agentOwnerUuid) === auth.actorUuid;
  return {
    ...activity,
    originConnectionUuid: canOpen ? activity.originConnectionUuid : null,
    canOpen,
  };
}
