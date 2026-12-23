import type { DocumentDraft, TaskDraft } from "@/services/proposal.service";

// Records, so that a field added to a draft type has to be listed here too.
const DOCUMENT_DRAFT_FIELDS: Record<keyof Omit<DocumentDraft, "uuid">, true> = { type: true, title: true, content: true };
const TASK_DRAFT_FIELDS: Record<keyof Omit<TaskDraft, "uuid">, true> = {
  title: true, description: true, storyPoints: true, priority: true, isDeploy: true,
  acceptanceCriteria: true, acceptanceCriteriaItems: true, dependsOnDraftUuids: true, kind: true,
};

// A field sent as undefined stays in the copy, because an update clears the stored value that way.
function pickFields<T extends object>(input: T, fields: Record<string, true>): Omit<T, "uuid"> {
  return Object.fromEntries(Object.entries(input).filter(([key]) => Object.hasOwn(fields, key))) as Omit<T, "uuid">;
}

/** The document draft fields of the input, without its UUID or unknown keys. */
export function documentDraftFields<T extends Partial<DocumentDraft>>(input: T) {
  return pickFields(input, DOCUMENT_DRAFT_FIELDS);
}

/** The task draft fields of the input, without its UUID or unknown keys. */
export function taskDraftFields<T extends Partial<TaskDraft>>(input: T) {
  const fields = pickFields(input, TASK_DRAFT_FIELDS) as Omit<T, "uuid"> & Pick<Partial<TaskDraft>, "acceptanceCriteriaItems">;
  if (fields.acceptanceCriteriaItems) {
    fields.acceptanceCriteriaItems = fields.acceptanceCriteriaItems.map(({ description, required }) => ({ description, required }));
  }
  return fields;
}
