"use client";

import { useId } from "react";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export interface AgentSelectOption {
  uuid: string;
  name: string;
  disabled?: boolean;
  description?: string;
}

export function AgentSelect({ agents, value, onValueChange, placeholder, emptyLabel, disabled, ariaLabel, nameOnlyWhenSelected }: {
  agents: AgentSelectOption[];
  value: string;
  onValueChange: (uuid: string) => void;
  placeholder: string;
  emptyLabel: string;
  disabled?: boolean;
  ariaLabel?: string;
  /** Shows the chosen agent without its description, for a caller that explains the choice next to the select. */
  nameOnlyWhenSelected?: boolean;
}) {
  const id = useId();

  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectTrigger className={`w-full min-w-0 border-border${nameOnlyWhenSelected ? " [&_[data-slot=agent-select-description]]:hidden" : ""}`} aria-label={ariaLabel ?? placeholder}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className="z-[120] max-h-[min(18rem,var(--radix-select-content-available-height))] w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-2rem)]" position="popper">
        {agents.length > 0 ? agents.map((agent) => (
          // A row that can't be picked dims its avatar and name. Its description says why, so it stays readable.
          <SelectItem key={agent.uuid} value={agent.uuid} textValue={agent.name} disabled={agent.disabled} aria-describedby={agent.description ? `${id}-${agent.uuid}` : undefined} className="group/agent data-[disabled]:opacity-100">
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="group-data-[disabled]/agent:opacity-50"><AgentAvatar name={agent.name} size={20} className="shrink-0 rounded-full" /></span>
              <span className="min-w-0">
                <span className="block break-all group-data-[disabled]/agent:opacity-50">{agent.name}</span>
                {agent.description && <span id={`${id}-${agent.uuid}`} data-slot="agent-select-description" className="block max-w-72 whitespace-normal text-xs text-muted-foreground">{agent.description}</span>}
              </span>
            </span>
          </SelectItem>
        )) : <p className="px-3 py-2 text-xs text-muted-foreground">{emptyLabel}</p>}
      </SelectContent>
    </Select>
  );
}
