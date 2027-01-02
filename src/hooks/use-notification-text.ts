import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { NotificationDetails } from "@/types/notification-details";

/** The sentence of a notification. One about a pull request names it. An older one has no details, so it gets the text of its type. */
export function useNotificationText() {
  const t = useTranslations("notifications");
  return useCallback(({ action, entityType, details }: { action: string; entityType?: string; details?: NotificationDetails }): string => {
    const plain = () => t(`types.${action}` as Parameters<typeof t>[0]);
    if (!details?.pullRequest) return plain();
    const { news = [], failedChecks = 0, pullRequest: { repository, number } } = details;
    const pullRequest = { number: String(number), repository };
    if (action === "task_waits_for_you") return t("pullRequest.awaitedWaitingOn", pullRequest);
    if (action === "task_unblocked") return t("pullRequest.awaitedMerged", pullRequest);
    if (action === "pull_request_ready") return t("pullRequest.ready", pullRequest);
    if (action === "pull_request_too_large") return t("pullRequest.tooLarge", pullRequest);
    if (action !== "pull_request_needs_work" || !news.length) return plain();
    // About a task: the pull request that it waits for was closed.
    if (entityType === "task") return t("pullRequest.awaitedClosed", pullRequest);
    // A person merges, so these two are never news for a person.
    const parts = news.flatMap((kind) => (kind === "approved" || kind === "merged" ? [] : [t(`pullRequest.news.${kind}`, { count: failedChecks })]));
    return t("pullRequest.needsWork", { ...pullRequest, news: parts.join(t("pullRequest.separator")) });
  }, [t]);
}
