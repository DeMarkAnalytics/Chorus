// The four types of a web-link reference, each with its icon and the key of its name.
// The lists of references on an idea, a proposal and a task draw the same tag from it.
// A type is a gray tag with square corners (TYPE_TAG); it has no color of its own.

import { BookText, Github, GitPullRequest, Newspaper } from "lucide-react";
import { TYPE_TAG } from "@/lib/type-tag";

// Reference types must match REFERENCE_TYPES in reference-artifact.service.ts.
export const REFERENCE_TYPE_OPTIONS = [
  "docs",
  "repo",
  "issue_pr",
  "paper_blog",
] as const;
export type ReferenceTypeOption = (typeof REFERENCE_TYPE_OPTIONS)[number];

export const referenceTypeConfig: Record<
  ReferenceTypeOption,
  { labelKey: string; badgeClass: string; icon: typeof BookText }
> = {
  docs: {
    labelKey: "references.typeDocs",
    badgeClass: TYPE_TAG,
    icon: BookText,
  },
  repo: {
    labelKey: "references.typeRepo",
    badgeClass: TYPE_TAG,
    icon: Github,
  },
  issue_pr: {
    labelKey: "references.typeIssuePr",
    badgeClass: TYPE_TAG,
    icon: GitPullRequest,
  },
  paper_blog: {
    labelKey: "references.typePaperBlog",
    badgeClass: TYPE_TAG,
    icon: Newspaper,
  },
};

export function isKnownReferenceType(type: string): type is ReferenceTypeOption {
  return (REFERENCE_TYPE_OPTIONS as readonly string[]).includes(type);
}
