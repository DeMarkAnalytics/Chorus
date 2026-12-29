"use client";

import Link from "next/link";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { priorityColors } from "@/lib/priority-colors";
import { cn } from "@/lib/utils";

export function QueueLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={cn("text-primary underline-offset-4 hover:underline [overflow-wrap:anywhere]", className)} {...props} />;
}

export function QueuePriority({ priority }: { priority: string }) {
  const t = useTranslations("priority");
  return <Badge className={priorityColors[priority]}>{t.has(priority) ? t(priority) : priority}</Badge>;
}

export function QueueShowMore({ open, count, controls, onClick }: {
  open: boolean; count: number; controls: string; onClick: () => void;
}) {
  const t = useTranslations("agentQueue");
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <Button variant="secondary" size="sm" aria-expanded={open} aria-controls={controls} onClick={onClick}>
      <Icon className="size-3.5" aria-hidden="true" />
      {open ? t("showFewer") : t("more", { count })}
    </Button>
  );
}
