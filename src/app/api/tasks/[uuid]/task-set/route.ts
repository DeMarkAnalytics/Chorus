// GET/POST /api/tasks/[uuid]/task-set - the set of a task with what it waits for, and moving the task to another set.
import { NextRequest } from "next/server";
import { parseObjectBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { checkAgentPermission, getAuthContext } from "@/lib/auth";
import { requireEntityAccess } from "@/services/project-access.service";
import { moveTaskToSet } from "@/services/task-set-change.service";
import { describeMoveRefusal, getTaskSetOfTask } from "@/services/task-set-view.service";

type Params = { uuid: string };

export const GET = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:read");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "task", uuid, "viewer");
  return success({ taskSet: await getTaskSetOfTask(auth, uuid) });
});

// The service decides who may move the task: a person with editor access, or the agent that the idea is assigned to.
export const POST = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const denied = checkAgentPermission(auth, "task:write");
  if (denied) return denied;
  const { uuid } = await params;
  await requireEntityAccess(auth, "task", uuid, "viewer");
  const { taskSetUuid } = await parseObjectBody<{ taskSetUuid?: unknown }>(request);
  if (typeof taskSetUuid !== "string" || !taskSetUuid) return errors.validationError({ taskSetUuid: "taskSetUuid is required" });
  try {
    return success(await moveTaskToSet(auth, uuid, taskSetUuid));
  } catch (error) {
    throw await describeMoveRefusal(auth, uuid, error);
  }
});
