"use client";

import { useTranslations } from "next-intl";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/copy-text";

export function CopyBranchButton({ branch }: { branch: string }) {
  const t = useTranslations("branches");
  const copy = async () => {
    try {
      await copyText(branch);
      toast.success(t("branchCopied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  };
  return (
    <Button type="button" variant="ghost" size="icon" className="size-6 text-muted-foreground" aria-label={t("copyBranch")} onClick={() => void copy()}>
      <Copy className="size-3.5" />
    </Button>
  );
}
