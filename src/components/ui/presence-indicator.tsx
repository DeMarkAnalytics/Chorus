"use client";

import { usePresence, type PresenceEntry } from "@/hooks/use-presence";
import { nameIconColors } from "@/lib/icon-colors";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface PresenceIndicatorProps {
  entityType: string;
  entityUuid: string;
  /** Optional sub-entity for nested resources (e.g., draft within a proposal) */
  subEntityType?: string;
  subEntityUuid?: string;
  children: React.ReactNode;
  /** Place badge inside the border (for containers with overflow-hidden) */
  badgeInside?: boolean;
  /** Extra classes for the row of badges */
  badgeClassName?: string;
}

export function PresenceIndicator({ entityType, entityUuid, subEntityType, subEntityUuid, children, badgeInside, badgeClassName }: PresenceIndicatorProps) {
  const { getPresence } = usePresence();
  const entries = getPresence(entityType, entityUuid, subEntityType, subEntityUuid);

  const hasPresence = entries.length > 0;

  // Determine border style: mutate takes priority over view
  const hasMutate = hasPresence && entries.some((e) => e.action === "mutate");
  const borderStyle = hasMutate ? "outline-solid" : "outline-dashed";

  // Primary agent for border color (mutate > view, then most recent)
  const primary = hasPresence
    ? (hasMutate ? entries.find((e) => e.action === "mutate")! : entries[entries.length - 1])
    : null;

  return (
    <div
      className={cn("relative", primary && ["rounded-lg outline-2 -outline-offset-2", borderStyle, nameIconColors(primary.agentName).outline])}
      data-agent-present={hasPresence || undefined}
    >
      {/* Agent badges */}
      {hasPresence && (
        <div className={cn("absolute flex gap-1 z-10 justify-end", badgeInside ? "top-0.5 right-1.5 max-w-[70%]" : "-top-2.5 right-2 max-w-[80%]", badgeClassName)}>
          {entries.slice(0, 3).map((entry) => (
            <AgentBadge key={entry.agentUuid} entry={entry} />
          ))}
          {entries.length > 3 && (
            <Badge variant="secondary" className="border-border px-1.5 text-[10px] text-muted-foreground">
              +{entries.length - 3}
            </Badge>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

function AgentBadge({ entry }: { entry: PresenceEntry }) {
  const { surface, text } = nameIconColors(entry.agentName);

  return (
    <span
      className={cn("inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium whitespace-nowrap animate-in fade-in duration-300 ease-out sm:text-[11px] sm:px-2", surface, text)}
    >
      <AgentAvatar name={entry.agentName} size={14} className="rounded-full" />
      {entry.agentName}
    </span>
  );
}
