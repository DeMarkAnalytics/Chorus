// src/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/page.tsx
// Server Component — sends direct task links to the board address, /tasks?panel=<id>

import { redirect } from "next/navigation";
import { requireEntityInProject, requireProjectPageAccess } from "../../access-guard";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  params: Promise<{ uuid: string; taskUuid: string }>;
}

export default async function TaskDetailRedirect({ params, searchParams }: PageProps) {
  const { uuid: projectUuid, taskUuid } = await params;

  // The task must belong to this project and be visible to the caller → else 404
  const { auth } = await requireProjectPageAccess(projectUuid);
  await requireEntityInProject(auth, "task", taskUuid, projectUuid);

  const query = new URLSearchParams({ panel: taskUuid });
  for (const [name, value] of Object.entries(await searchParams)) {
    // The path names the task; middleware would open a leftover ?task= instead.
    if (name === "panel" || name === "task") continue;
    for (const item of [value ?? []].flat()) query.append(name, item);
  }
  redirect(`/projects/${projectUuid}/tasks?${query}`);
}
