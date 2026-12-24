import { useTranslations } from "next-intl";
import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";

/** Stands in for a linked task in a project the viewer cannot access. */
export function HiddenTaskLine({ className }: { className?: string }) {
  const t = useTranslations();
  return (
    <div className={cn("flex min-w-0 items-center gap-2 rounded-lg p-3", className)}>
      <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="text-xs text-muted-foreground">{t("tasks.hiddenLinkedTask")}</span>
    </div>
  );
}
