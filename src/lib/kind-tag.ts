/**
 * The word for the kind of an item in a list (idea, proposal, task, document): the color of the
 * kind on a card with an outline, and the square corners of every tag that names a type. It never
 * stands on `secondary`, where the kind colors are too weak in dark mode. A project and a project
 * group have no color of their own.
 */
// Tailwind only finds whole class names, so none of them is put together from parts.
const KIND_TAGS: Record<string, string> = {
  idea: "rounded-sm border border-border bg-card text-kind-idea",
  proposal: "rounded-sm border border-border bg-card text-kind-proposal",
  task: "rounded-sm border border-border bg-card text-kind-task",
  document: "rounded-sm border border-border bg-card text-kind-document",
};
const NO_KIND_COLOR = "rounded-sm border border-border bg-card text-muted-foreground";

/** The class names of the tag for a kind. A kind without a color of its own is gray. */
export function kindTag(kind: string | null | undefined): string {
  return kind && Object.hasOwn(KIND_TAGS, kind) ? KIND_TAGS[kind] : NO_KIND_COLOR;
}
