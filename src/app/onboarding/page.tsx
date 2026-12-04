"use client";

import { OnboardingWizard } from "./components/OnboardingWizard";
import { SourceCodeNotice } from "@/components/source-code-notice";

export default function OnboardingPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <OnboardingWizard />
      <SourceCodeNotice className="fixed bottom-3 left-1/2 -translate-x-1/2" />
    </div>
  );
}
