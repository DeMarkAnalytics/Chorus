import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function ProviderCard({ icon: Icon, name, description, selected = false, children }: {
  icon: LucideIcon; name: string; description: string; selected?: boolean; children?: ReactNode;
}) {
  return (
    <li>
      <Card className={cn("h-full gap-3.5 rounded-xl p-4 shadow-none", selected && "border-primary ring-1 ring-primary")}>
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary"><Icon className="size-[18px]" aria-hidden="true" /></span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{name}</p>
            <p className="text-xs text-muted-foreground">{description}</p>
          </div>
        </div>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-xs font-medium">{children}</div>
      </Card>
    </li>
  );
}
