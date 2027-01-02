import type { ReactNode } from "react";
import { CircleX, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

const TONES = {
  error: "border-error-border bg-error-surface text-error-text",
  warning: "border-warning-border bg-warning-surface text-warning-text",
};

export function Notice({ tone, title, children }: { tone: keyof typeof TONES; title: string; children?: ReactNode }) {
  const Icon = tone === "error" ? CircleX : TriangleAlert;
  return (
    <div role={tone === "error" ? "alert" : "note"} className={cn("flex gap-2.5 rounded-lg border px-3.5 py-3", TONES[tone])}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 space-y-0.5">
        <p className="text-[13px] font-semibold">{title}</p>
        {children && <div className="text-xs">{children}</div>}
      </div>
    </div>
  );
}
