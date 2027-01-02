"use client";

import { Fragment } from "react";
import Link from "next/link";
import { Ban, Eye, ListTodo, MessageCircle, MessageCircleQuestionMark, ThumbsUp } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { AwaitedPullRequest } from "@/components/branches/record-parts";
import { BLOCKED_TEXT } from "@/lib/task-block";
import type { QueueBlocker, QueueEntry } from "@/services/agent-queue.service";
import type { BlockingTask } from "@/services/dependency-blockers.service";

const linkClass = "text-primary underline-offset-4 hover:underline";

export function QueueBlockers({ entry, viewerUuid }: { entry: QueueEntry; viewerUuid?: string }) {
  const t = useTranslations("agentQueue.blockers");
  const blockText = useTranslations("tasks.block");
  const format = useFormatter();
  const nameOf = (person: { uuid: string; name: string }) =>
    person.name && (person.uuid === viewerUuid ? t("you", { name: person.name }) : person.name);
  const namesOf = (people: { uuid: string; name: string }[] = []) =>
    format.list(people.map(nameOf).filter(Boolean), { type: "disjunction" });
  const taskLink = ({ projectUuid, uuid, title }: Pick<BlockingTask, "projectUuid" | "uuid" | "title">) => (
    <Link className={linkClass} href={`/projects/${projectUuid}/tasks/${uuid}`}>{title}</Link>
  );
  const openEntry = (label: string) => entry.title !== null &&
    taskLink({ projectUuid: entry.projectUuid, uuid: entry.taskUuid, title: label });
  const ownerOf = (task: BlockingTask) => {
    const name = task.assignee && nameOf(task.assignee);
    return name ? t("owner", { name }) : t("noOwner");
  };

  const taskDetails = (task: BlockingTask, details: string) =>
    task.blocked ? t("markedAsBlocked", { details }) : details;

  function describe(blocker: QueueBlocker) {
    switch (blocker.kind) {
      case "dependency": {
        const { task } = blocker;
        if (!("uuid" in task)) return { Icon: ListTodo, text: t("hiddenDependency") };
        const names = namesOf(task.reviewers);
        const detail = t.rich("dependency", { task: () => taskLink(task), owner: taskDetails(task, ownerOf(task)) });
        const tail = (() => {
          switch (task.state) {
            case "in_progress":
              return t("inProgress");
            case "waits_for_review":
              return t("review", { names, named: names ? "yes" : "no" });
            case "waiting": {
              const clearFirst = "clearFirst" in blocker ? blocker.clearFirst : [];
              if (!clearFirst.length) return null;
              return t.rich("clearFirst", { tasks: () => clearFirst.map((item, index) => (
                <Fragment key={"uuid" in item ? item.uuid : "hidden"}>
                  {index > 0 && t("separator")}
                  {"uuid" in item ? t.rich("clearTask", {
                    task: () => taskLink(item),
                    owner: taskDetails(item, item.state === "waits_for_review"
                      ? t("clearReview", { names: namesOf(item.reviewers), named: namesOf(item.reviewers) ? "yes" : "no" })
                      : ownerOf(item)),
                  }) : t("hiddenTask")}
                </Fragment>
              )) });
            }
            default:
              return null;
          }
        })();
        return { Icon: task.state === "waits_for_review" ? Eye : ListTodo, text: <>{detail}{tail}</> };
      }
      case "questions":
      case "approval_request":
      case "mention": {
        if (entry.title === null) return null;
        const names = namesOf(blocker.waitingFor);
        const details = { names, named: names ? "yes" : "no" };
        if (blocker.kind === "questions") {
          return {
            Icon: MessageCircleQuestionMark,
            text: <>{t("questions", { ...details, count: blocker.questionCount ?? 0 })} {openEntry(t("openQuestions"))}</>,
          };
        }
        if (blocker.kind === "approval_request") {
          return { Icon: ThumbsUp, text: <>{t("approval", details)} {openEntry(t("openRequest"))}</> };
        }
        return { Icon: MessageCircle, text: <>{t("mention", details)} {openEntry(t("openTask"))}</> };
      }
      case "manual_block": {
        if (!("block" in blocker) || entry.title === null) return null;
        const { reason, waitingOn, waitingOnUnavailable, until, setBy, pullRequest } = blocker.block;
        const recipient = waitingOn && nameOf(waitingOn);
        const setter = setBy && nameOf(setBy);
        const details = [
          waitingOn ? (recipient ? t("waitingOn", { name: recipient }) : blockText("waitingOnUnavailable"))
            : waitingOnUnavailable ? blockText("waitingOnUnavailable") : t("outside"),
          until && t("until", { time: format.dateTime(new Date(until), { dateStyle: "medium", timeStyle: "short" }) }),
          setter && t("setBy", { name: setter }),
        ].filter(Boolean).join(t("detailSeparator"));
        const punctuated = /[.!?。！？…][\p{Pe}\p{Pf}"']*$/u.test(reason.trimEnd()) ? "yes" : "no";
        return { Icon: Ban, text: <>{t("manual", { reason, details, punctuated })} {openEntry(t("openTask"))}</>, pullRequest };
      }
      default:
        return null;
    }
  }

  const lines = entry.blockers.map(describe);
  if (!lines.some(Boolean)) return null;
  return (
    <div className="space-y-1 pt-1 text-xs leading-relaxed">
      {lines.map((line, index) => {
        if (!line) return null;
        const { Icon, text } = line;
        return (
          <div key={index} className="flex min-w-0 items-start gap-1.5">
            <Icon aria-hidden="true" className={`mt-0.5 size-3 shrink-0 ${BLOCKED_TEXT}`} />
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <p>{text}</p>
              {"pullRequest" in line && line.pullRequest && <AwaitedPullRequest pullRequest={line.pullRequest} as="link" />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
