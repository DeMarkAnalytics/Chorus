import { CollapsibleMarkdown } from "@/components/collapsible-markdown";
import { cn } from "@/lib/utils";

interface CriterionEvidenceProps {
  label: string;
  content: string | null;
  className?: string;
}

export function CriterionEvidence({ label, content, className }: CriterionEvidenceProps) {
  if (!content) return null;

  return (
    <div className={cn("min-w-0 p-2", className)}>
      <span className="text-[10px] font-medium text-muted-foreground">{label}</span>
      {/* Remount Streamdown when an evidence edit preserves the same source positions. */}
      <CollapsibleMarkdown
        key={content}
        content={content}
        guardOutside
        className={cn(
          "mt-0.5 break-words text-[11px] text-foreground [overflow-wrap:anywhere]",
          "[&_h4]:text-[13px] [&_h5]:text-[13px] [&_h6]:text-[13px]",
          "[&_[data-streamdown=inline-code]]:text-[11px]",
          "[&_[data-streamdown=code-block-body]]:text-[11px] [&_pre>code>span]:before:text-[11px]",
          "[&_th]:text-[11px] [&_td]:text-[11px]",
          "[&_:is(th,td,th_*,td_*)]:[overflow-wrap:normal]",
        )}
      />
    </div>
  );
}
