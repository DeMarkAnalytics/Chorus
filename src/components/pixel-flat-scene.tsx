"use client";

import type { PlacedAgent, ZoneId } from "@/lib/pixel-scene-layout";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

// Same order as the activity states: working, waiting, researching, planning, idle.
const ZONE_ORDER: readonly ZoneId[] = ["workstation", "waiting", "library", "whiteboard", "arcade"];

export type FlatZoneLabels = Record<ZoneId, string>;

export interface PixelFlatSceneProps {
  agents: PlacedAgent[];
  // Caption above the zones, already translated.
  countText: string;
  labels: FlatZoneLabels;
  // A short translated note for an empty zone.
  emptyText: string;
  onAgentsSelect?: (keys: string[]) => void;
  selectedKeys?: readonly string[];
}

/**
 * The flat 2D Pixel View: the five activity zones as cards listing their agents. Plain DOM, no canvas,
 * so it works wherever the isometric scene cannot (and for users who prefer it).
 */
export function PixelFlatScene({ agents, countText, labels, emptyText, onAgentsSelect, selectedKeys }: PixelFlatSceneProps) {
  const selected = new Set(selectedKeys ?? []);
  return (
    <div data-testid="pixel-flat-scene" className="space-y-3 bg-background p-3">
      <p className="text-xs text-muted-foreground">{countText}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {ZONE_ORDER.map((zone) => {
          const inZone = agents.filter((agent) => agent.zone === zone).sort((a, b) => a.home - b.home);
          return (
            <Card key={zone} role="group" aria-label={labels[zone]} className="gap-2 py-3">
              <CardHeader className="px-3">
                <CardTitle className="flex items-center justify-between text-xs font-semibold tracking-wide text-muted-foreground">
                  <span>{labels[zone]}</span>
                  <span>{inZone.length}</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-1.5 px-3">
                {inZone.length === 0 && <span className="text-xs text-muted-foreground">{emptyText}</span>}
                {inZone.map((agent) => (
                  <Button
                    key={agent.key}
                    type="button"
                    size="sm"
                    variant={selected.has(agent.key) ? "default" : "outline"}
                    aria-pressed={selected.has(agent.key)}
                    className={cn("h-7 max-w-full gap-1.5 px-1.5 text-xs")}
                    title={agent.name}
                    onClick={() => onAgentsSelect?.([agent.key])}
                  >
                    {/* The button text already names the agent, so the avatar stays out of the accessible name. */}
                    <span aria-hidden="true" className="contents">
                      <AgentAvatar name={agent.name} size={18} animate={false} />
                    </span>
                    <span className="truncate">{agent.name}</span>
                  </Button>
                ))}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
