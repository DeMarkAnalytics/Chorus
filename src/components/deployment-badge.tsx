"use client";

import { Rocket } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

export function DeploymentBadge({ compact = false }: { compact?: boolean }) {
  const t = useTranslations("common");
  return (
    <Badge variant="secondary" className={compact ? "gap-0.5 px-0.5 text-[11px]" : undefined}>
      <Rocket aria-hidden="true" />
      {t("deployment")}
    </Badge>
  );
}
