// The four types of a reference are gray tags: a type has no color of its own.
import { describe, expect, it } from "vitest";
import { TYPE_TAG } from "@/lib/type-tag";
import { isKnownReferenceType, REFERENCE_TYPE_OPTIONS, referenceTypeConfig } from "../reference-type-config";

describe("reference types", () => {
  it("all have the gray type tag, and each has an icon and a name of its own", () => {
    expect(REFERENCE_TYPE_OPTIONS).toEqual(["docs", "repo", "issue_pr", "paper_blog"]);
    const configs = REFERENCE_TYPE_OPTIONS.map((type) => referenceTypeConfig[type]);
    expect(configs.map(({ badgeClass }) => badgeClass)).toEqual(Array(4).fill(TYPE_TAG));
    expect(new Set(configs.map(({ icon }) => icon)).size).toBe(4);
    expect(configs.map(({ labelKey }) => labelKey)).toEqual(["references.typeDocs", "references.typeRepo", "references.typeIssuePr", "references.typePaperBlog"]);
  });

  it("knows its four types and no other", () => {
    expect(REFERENCE_TYPE_OPTIONS.every(isKnownReferenceType)).toBe(true);
    expect(isKnownReferenceType("video")).toBe(false);
  });
});
