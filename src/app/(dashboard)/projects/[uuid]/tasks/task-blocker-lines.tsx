import { Ban, Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { AwaitedPullRequest } from "@/components/branches/record-parts";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { BLOCKED_OUTLINE, BLOCKED_SURFACE, BLOCKED_TEXT, type TaskBlock } from "@/lib/task-block";
import type { TaskDependencyInfo } from "@/services/task.service";

interface TaskBlockerLinesProps {
  block?: TaskBlock | null;
  unfinished: TaskDependencyInfo[];
  variant: "board" | "list";
}

export function TaskBlockerLines({ block, unfinished, variant }: TaskBlockerLinesProps) {
  const t = useTranslations();
  if (!block && unfinished.length === 0) return null;

  const board = variant === "board";
  const spacing = board ? "mb-2" : "mt-2 min-w-0";
  const row = board ? "flex items-center gap-1.5" : "flex items-start gap-1.5";
  const icon = board ? "h-3 w-3 shrink-0" : "mt-0.5 h-3 w-3 shrink-0";
  const text = board ? "text-[9px] font-medium leading-tight" : "min-w-0 wrap-anywhere text-xs font-medium";

  const reason = block && (
    <div className={row}>
      <Ban className={icon} />
      <span className={board ? `min-w-0 truncate ${text}` : text}>
        {t("tasks.block.cardReason", { reason: block.reason })}
      </span>
    </div>
  );

  return (
    <div className={`${spacing} space-y-0.5 rounded-md px-2 py-1 ${BLOCKED_OUTLINE} ${BLOCKED_SURFACE} ${BLOCKED_TEXT}`}>
      {block && board ? (
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>{reason}</TooltipTrigger>
            <TooltipContent className="max-w-72 whitespace-pre-wrap break-words">{block.reason}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : reason}
      {block?.pullRequest && <AwaitedPullRequest pullRequest={block.pullRequest} as="text" className="py-0.5" />}
      {unfinished.length > 0 && (
        <div className={row}>
          <Lock className={icon} />
          <span className={board ? `${text} line-clamp-1` : text}>
            {t("tasks.blockedBy", { tasks: unfinished.map((dependency) => dependency.title).join(", ") })}
          </span>
        </div>
      )}
    </div>
  );
}
