import Link from "next/link";
import { useTranslations } from "next-intl";
import { KeyRound } from "lucide-react";

// Shown to users who can write designs but have not linked their own token for a provider.
export function TokenPrompt({ providerName }: { providerName?: string }) {
  const t = useTranslations("designLinks");
  return (
    <div role="note" className="flex items-start gap-2 rounded-lg border border-border bg-secondary p-3 text-xs text-muted-foreground">
      <KeyRound className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p>
        {providerName ? t("tokenPromptNamed", { provider: providerName }) : t("tokenPrompt")}{" "}
        <Link href="/settings/design-plugins" className="font-medium text-primary hover:underline">{t("tokenPromptLink")}</Link>
      </p>
    </div>
  );
}
