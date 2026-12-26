"use client";

// Callers decide when to show the shared daemon command.
import { copyText } from "@/lib/copy-text";
import { useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check, Copy, Terminal } from "lucide-react";
import { Button } from "@/components/ui/button";

// ---------------------------------------------------------------------------
// Single source of truth for the daemon command.
//
// DeMark fork: npx would fetch upstream's build from npm, so the CTA shows the installed `chorus` bin. "Learn more" leads to the install guide for anyone without it.
// `daemon` resolves credentials by flag > env > ~/.chorus/daemon.json (written by `login`) >
// plugin fallback, so a first-time user runs `login` then `daemon`.
// ---------------------------------------------------------------------------
export const DAEMON_START_COMMAND = "chorus daemon";
export const DAEMON_LOGIN_COMMAND = "chorus login";

// Where "Learn more" points: the onboarding wizard (which includes the
// multi-agent install guide as one of its steps) is the stable, always-available
// route covering how to connect an agent. We link to the wizard rather than
// inventing a new standalone route; it opens at the start of the flow.
const LEARN_MORE_HREF = "/onboarding";

export type DaemonConnectCtaVariant = "compact" | "prominent";

function CommandLine({ command }: { command: string }) {
  const t = useTranslations("daemonConnectCta");
  const common = useTranslations("common");
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copyAttempt = useRef(0);

  const copy = async () => {
    const attempt = ++copyAttempt.current;
    setCopyStatus("idle");
    try {
      await copyText(command);
      if (attempt !== copyAttempt.current) return;
      setCopyStatus("copied");
      setTimeout(() => {
        if (attempt === copyAttempt.current) setCopyStatus("idle");
      }, 2000);
    } catch {
      if (attempt === copyAttempt.current) setCopyStatus("failed");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className="flex-1 overflow-x-auto rounded-md bg-foreground px-3 py-2 font-mono text-[12.5px] leading-relaxed text-background">
        {command}
      </code>
      <Button
        variant="outline"
        size="sm"
        onClick={copy}
        aria-label={copyStatus === "copied" ? t("copied") : t("copy")}
        aria-live="polite"
        className="shrink-0"
      >
        {copyStatus === "copied" ? (
          <>
            <Check className="mr-1 h-4 w-4 text-green-500" />
            {t("copied")}
          </>
        ) : (
          <>
            <Copy className="mr-1 h-4 w-4" />
            {t("copy")}
          </>
        )}
      </Button>
      {copyStatus === "failed" && <p role="alert" className="basis-full text-sm text-destructive">{common("copyFailed")}</p>}
    </div>
  );
}

export function DaemonConnectCta({ variant }: { variant: DaemonConnectCtaVariant }) {
  const t = useTranslations("daemonConnectCta");

  if (variant === "compact") {
    // Narrow surface (sidebar pill popover ~360px): tight spacing, the primary
    // start command + copy, and a condensed login note + learn-more link.
    return (
      <div className="flex flex-col gap-2.5 px-1 py-1.5">
        <div className="flex items-start gap-2">
          <Terminal className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            {t("body")}
          </p>
        </div>
        <CommandLine command={DAEMON_START_COMMAND} />
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">
          {t("loginNote", { command: DAEMON_LOGIN_COMMAND })}
        </p>
        <Link
          href={LEARN_MORE_HREF}
          className="text-[12px] font-medium text-primary hover:text-[#A65F3C] hover:underline"
        >
          {t("learnMore")}
        </Link>
      </div>
    );
  }

  // Prominent surface (onboarding completion screen, also fine in the wider
  // Agent Connections modal): a framed "next step" card with headline, the
  // "installed plugin ≠ resident online" body, command + copy, login note, and
  // the learn-more link.
  return (
    <div className="flex w-full flex-col gap-3 rounded-xl border border-[#EFEBE4] dark:border-[#2a2a2e] bg-[#FCFBF8] dark:bg-[#1e1d1b] p-5 text-left">
      <div className="flex items-center gap-2">
        <Terminal className="h-4 w-4 text-primary" aria-hidden />
        <h3 className="text-[14px] font-semibold text-foreground">
          {t("headline")}
        </h3>
      </div>
      <p className="text-[13px] leading-relaxed text-muted-foreground">{t("bodyLong")}</p>
      <CommandLine command={DAEMON_START_COMMAND} />
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        {t("loginNote", { command: DAEMON_LOGIN_COMMAND })}
      </p>
      <Link
        href={LEARN_MORE_HREF}
        className="text-[12.5px] font-medium text-primary hover:text-[#A65F3C] hover:underline"
      >
        {t("learnMore")}
      </Link>
    </div>
  );
}
