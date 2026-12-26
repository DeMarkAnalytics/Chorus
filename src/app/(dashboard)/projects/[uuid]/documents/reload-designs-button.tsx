"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/hooks/use-progress-router";

/** "Retry" for designs that could not be read: the server reads the page's data again, and with it the designs. */
export function ReloadDesignsButton() {
  const t = useTranslations("designLinks");
  const router = useRouter();
  const [loading, startLoading] = useTransition();
  return (
    <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => startLoading(() => router.refresh())}>
      {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
      {t("retry")}
    </Button>
  );
}
