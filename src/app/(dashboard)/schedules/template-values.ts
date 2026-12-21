import type { ScheduleTemplate } from "@/services/schedule.service";

export function templateValues(template: ScheduleTemplate) {
  return {
    title: template.title,
    description: template.description || null,
    priority: template.priority ?? "medium",
    storyPoints: template.storyPoints ?? null,
    acceptanceCriteriaItems: template.acceptanceCriteriaItems.map(({ description, required }) => ({
      description,
      required: required ?? true,
    })),
  };
}
