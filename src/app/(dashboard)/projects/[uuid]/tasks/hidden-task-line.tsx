import { useTranslations } from "next-intl";
import { Lock } from "lucide-react";

/** Stands in for a linked task in a project the viewer cannot access. */
export function HiddenTaskLine() {
  const t = useTranslations();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="text-xs text-muted-foreground">{t("tasks.hiddenLinkedTask")}</span>
    </div>
  );
}
