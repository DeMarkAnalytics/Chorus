"use client";

import { OnboardingWizard } from "./components/OnboardingWizard";
import { SourceCodeNotice } from "@/components/source-code-notice";

export default function OnboardingPage() {
  return (
    // A column: the notice stands under the steps, so it can't lie over "Skip for now" in a low window.
    <div className="flex min-h-screen flex-col items-center gap-4 bg-background p-4">
      <div className="flex w-full flex-1 items-center justify-center">
        <OnboardingWizard />
      </div>
      <SourceCodeNotice className="shrink-0" />
    </div>
  );
}
