"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { UserIdentityAvatar as UserAvatar } from "@/components/user-identity-avatar";
import { formatDateTime } from "@/lib/format-date";
import type { TaskBlock, TaskBlockActor } from "@/lib/task-block";

/** Text and icon colour of everything that says a task is blocked. */
export const BLOCKED_TEXT = "text-[#B33C00] dark:text-[#F0A050]";
export const BLOCKED_SURFACE = "bg-[#FFF3E0] dark:bg-[#3a2a12]";

export function BlockActorAvatar({ actor, size }: { actor: TaskBlockActor; size: number }) {
  return actor.type === "agent"
    ? <AgentAvatar name={actor.name} size={size} className="shrink-0 rounded-full" />
    : <UserAvatar userUuid={actor.uuid} name={actor.name} avatarSeed={actor.avatarSeed} size={size} decorative />;
}

function ActorName({ actor }: { actor: TaskBlockActor }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 font-medium">
      <BlockActorAvatar actor={actor} size={16} />
      <span className="truncate">{actor.name}</span>
    </span>
  );
}

/** Who and when of a block, one line per fact it has. `showOrigin` adds since when and who set it. */
export function TaskBlockFacts({ block, showOrigin = false }: { block: TaskBlock; showOrigin?: boolean }) {
  const t = useTranslations("tasks.block");
  const facts: Array<[label: string, value: ReactNode]> = [];
  if (block.waitingOn) facts.push([t("waitingOn"), <ActorName key="waitingOn" actor={block.waitingOn} />]);
  if (showOrigin) facts.push([t("since"), formatDateTime(block.since)]);
  if (block.until) facts.push([t("until"), formatDateTime(block.until)]);
  if (showOrigin && block.setBy) facts.push([t("setBy"), <ActorName key="setBy" actor={block.setBy} />]);
  if (facts.length === 0) return null;
  return (
    <dl className="mt-2 grid grid-cols-[minmax(76px,max-content)_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
