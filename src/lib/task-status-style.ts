// The two colour sets of task status badges. They differ on purpose today: the task panel has one, the list of blocking tasks another.

/** The task panel, and every list that follows it. */
export const TASK_PANEL_STATUS_COLORS: Record<string, string> = {
  open: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1976D2] dark:text-[#5AA9F0]",
  in_progress: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#5A9E6F] dark:text-[#6FD19A]",
  to_verify: "bg-[#F3E5F5] dark:bg-[#281630] text-[#7B1FA2] dark:text-[#C98FE0]",
  done: "bg-[#E0F2F1] dark:bg-[#12292a] text-[#00796B] dark:text-[#4FD1C0]",
  closed: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
};

/** The dialog for a start that was refused. An unknown status gets `BLOCKER_STATUS_FALLBACK`. */
export const BLOCKER_STATUS_COLORS: Record<string, string> = {
  in_progress: "bg-[#FFF3E0] dark:bg-[#3a2a12] text-[#E65100] dark:text-[#F0A050]",
  assigned: "bg-[#E8F5E9] dark:bg-[#14281a] text-[#2E7D32] dark:text-[#5FD07E]",
  open: "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground",
  to_verify: "bg-[#E3F2FD] dark:bg-[#13253a] text-[#1565C0] dark:text-[#5AA9F0]",
};
export const BLOCKER_STATUS_FALLBACK = "bg-[#F5F5F5] dark:bg-[#1e1e20] text-muted-foreground";

/** The message key under `status.` of each task status. */
export const TASK_STATUS_KEYS: Record<string, string> = {
  open: "open",
  assigned: "assigned",
  in_progress: "inProgress",
  to_verify: "toVerify",
  done: "done",
  closed: "closed",
};
