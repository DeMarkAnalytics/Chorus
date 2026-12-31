"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { SOURCE_CODE_URL } from "@/lib/fork-release";
import { cn } from "@/lib/utils";

// AGPL-3.0 §13: network users of this modified fork must be offered its source.
export function SourceCodeNotice({ className }: { className?: string }) {
  const t = useTranslations("sourceNotice");
  const sha = process.env.NEXT_PUBLIC_GIT_SHA?.trim() ?? "";

  return (
    <div className={cn("flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground", className)}>
      <Button variant="link" size="sm" asChild className="h-auto p-0 text-xs text-muted-foreground">
        <a href={SOURCE_CODE_URL} target="_blank" rel="noopener noreferrer" aria-label={t("aria")}>
          {t("link")}
        </a>
      </Button>
      <span>(AGPL-3.0)</span>
      {/^[0-9a-f]{7,40}$/i.test(sha) && <span className="font-mono">· {sha.slice(0, 7)}</span>}
    </div>
  );
}
