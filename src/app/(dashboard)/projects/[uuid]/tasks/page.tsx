// src/app/(dashboard)/projects/[uuid]/tasks/page.tsx
// Server Component — task list view; ?panel={id} opens a task
// Legacy ?task={id} redirect is handled by middleware (HTTP 307)

import { TasksPageContent } from "./tasks-page-content";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  params: Promise<{ uuid: string }>;
}

export default async function TasksPage({ params, searchParams }: PageProps) {
  const { uuid: projectUuid } = await params;

  return <TasksPageContent projectUuid={projectUuid} searchParams={await searchParams} />;
}
