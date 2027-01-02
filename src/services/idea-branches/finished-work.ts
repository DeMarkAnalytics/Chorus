// Which tasks a pull request belongs to, and whether their work is finished.
import { loadIdeaTaskContexts } from "@/services/idea-task-context.service";
import { computeIdeaDerivedStatus } from "@/services/idea.service";
import type { ResearchDb } from "@/services/research-eligibility.service";
import { FINISHED_TASK_STATUSES } from "@/services/task-completion";
import { directIdeasOfTasks } from "./direct-idea";

type Task = { uuid: string; status: string; projectUuid: string; ideaUuid: string | null; proposalUuid: string | null };
type Row<T extends Task> = {
  uuid: string; repository: { idea: { uuid: string; projectUuid: string; status: string; elaborationStatus: string | null } }; tasks: { task: T }[];
};

/**
 * The linked tasks of each record that still belong to its idea, and whether the work is finished: every one of them is, or for a
 * record without a task, the idea is.
 */
export async function workOf<T extends Task>(db: ResearchDb, companyUuid: string, rows: Row<T>[]): Promise<Map<string, { tasks: T[]; finished: boolean }>> {
  const ideaOf = await directIdeasOfTasks(db, companyUuid, rows.flatMap(({ tasks }) => tasks.map(({ task }) => task)));
  const linked = rows.map(({ uuid, repository: { idea }, tasks }) => ({
    uuid, idea, tasks: tasks.map(({ task }) => task).filter((task) => task.projectUuid === idea.projectUuid && ideaOf.get(task.uuid) === idea.uuid),
  }));
  const ideas = [...new Map(linked.filter(({ tasks }) => !tasks.length).map(({ idea }) => [idea.uuid, idea])).values()];
  const contexts = ideas.length ? await loadIdeaTaskContexts(db, companyUuid, ideas) : new Map();
  return new Map(linked.map(({ uuid, idea, tasks }) => [uuid, {
    tasks,
    finished: tasks.length ? tasks.every(({ status }) => FINISHED_TASK_STATUSES.includes(status))
      : idea.status === "closed" || computeIdeaDerivedStatus(idea, contexts.get(idea.uuid)).derivedStatus === "done",
  }]));
}
