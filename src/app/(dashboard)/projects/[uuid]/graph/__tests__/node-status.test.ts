// src/app/(dashboard)/projects/[uuid]/graph/__tests__/node-status.test.ts
//
// Unit tests for the shared resource-graph status presentation module.
//
// The module says what the badge of a graph card shows. Its colors are color
// roles: a status has the roles of `@/lib/status-colors`, as in every other
// place of the app, and the type of a document is a gray tag.
//
// We also pin: (a) every concrete status has a defined i18n labelKey;
// (b) an unknown / sentinel value resolves to UNKNOWN_FALLBACK (no crash, no
// dangling labelKey).

import { describe, it, expect } from "vitest";
import {
  KNOWN_STATUS_VALUES,
  STATUS_UNKNOWN_SENTINEL,
  UNKNOWN_FALLBACK,
  resolveNodeStatusVisual,
} from "../node-status";
import { statusColors } from "@/lib/status-colors";
import type { ResourceGraphNodeType } from "@/services/resource-graph.service";

const TYPES: ResourceGraphNodeType[] = ["idea", "proposal", "task", "document"];

describe("resolveNodeStatusVisual — color roles", () => {
  it("returns a label and three role class names for every known status", () => {
    for (const type of TYPES) {
      for (const value of KNOWN_STATUS_VALUES[type]) {
        const visual = resolveNodeStatusVisual(type, value);
        expect(visual.labelKey, `${type}/${value}: labelKey`).toMatch(/\w+\.\w+/);
        expect(visual.colors.surface, `${type}/${value}: surface`).toMatch(/^bg-[a-z0-9-]+$/);
        expect(visual.colors.text, `${type}/${value}: text`).toMatch(/^text-[a-z0-9-]+$/);
        expect(visual.colors.outline, `${type}/${value}: outline`).toMatch(/^border-[a-z0-9-]+$/);
      }
    }
  });

  it("gives a status the roles of the shared status list, as a round pill", () => {
    for (const type of ["idea", "proposal", "task"] as const) {
      for (const value of KNOWN_STATUS_VALUES[type]) {
        const visual = resolveNodeStatusVisual(type, value);
        expect(visual.colors, `${type}/${value}`).toEqual(statusColors(type, value));
        expect(visual.shape, `${type}/${value}`).toBe("pill");
      }
    }
  });

  it("gives each status of a task its own family", () => {
    expect(resolveNodeStatusVisual("task", "open").colors.text).toBe("text-status-open-text");
    expect(resolveNodeStatusVisual("task", "assigned").colors.text).toBe("text-status-assigned-text");
    expect(resolveNodeStatusVisual("task", "in_progress").colors.text).toBe("text-status-in-progress-text");
    expect(resolveNodeStatusVisual("task", "to_verify").colors.text).toBe("text-status-to-verify-text");
    expect(resolveNodeStatusVisual("task", "done").colors.text).toBe("text-status-done-text");
    expect(resolveNodeStatusVisual("task", "closed").colors.text).toBe("text-status-closed-text");
  });

  it("colors an idea by who has to act, and a proposal by its status", () => {
    expect(resolveNodeStatusVisual("idea", "open").colors.surface).toBe("bg-secondary");
    expect(resolveNodeStatusVisual("idea", "building").colors.surface).toBe("bg-info-surface");
    expect(resolveNodeStatusVisual("idea", "verify_work").colors.surface).toBe("bg-warning-surface");
    expect(resolveNodeStatusVisual("idea", "done").colors.surface).toBe("bg-status-done-surface");
    expect(resolveNodeStatusVisual("proposal", "draft").colors.surface).toBe("bg-secondary");
    expect(resolveNodeStatusVisual("proposal", "pending").colors.surface).toBe("bg-warning-surface");
    expect(resolveNodeStatusVisual("proposal", "approved").colors.surface).toBe("bg-success-surface");
    expect(resolveNodeStatusVisual("proposal", "closed").colors.surface).toBe("bg-status-closed-surface");
  });

  it("shows every type of a document as the same gray tag", () => {
    for (const value of KNOWN_STATUS_VALUES.document) {
      const visual = resolveNodeStatusVisual("document", value);
      expect(visual.shape, value).toBe("tag");
      expect(visual.colors.surface, value).toBe("bg-secondary");
      expect(visual.colors.text, value).toBe("text-muted-foreground");
    }
  });
});

describe("resolveNodeStatusVisual — label namespaces (no new i18n key roots)", () => {
  it("idea hints resolve under `ideaTracker.badge.*`", () => {
    for (const value of KNOWN_STATUS_VALUES.idea) {
      expect(resolveNodeStatusVisual("idea", value).labelKey).toMatch(
        /^ideaTracker\.badge\./,
      );
    }
  });

  it("proposal / task lifecycle resolves under `status.*`", () => {
    for (const value of KNOWN_STATUS_VALUES.proposal) {
      expect(resolveNodeStatusVisual("proposal", value).labelKey).toMatch(/^status\./);
    }
    for (const value of KNOWN_STATUS_VALUES.task) {
      expect(resolveNodeStatusVisual("task", value).labelKey).toMatch(/^status\./);
    }
  });

  it("document type resolves under `documents.type*`", () => {
    for (const value of KNOWN_STATUS_VALUES.document) {
      expect(resolveNodeStatusVisual("document", value).labelKey).toMatch(
        /^documents\.type/,
      );
    }
  });
});

describe("resolveNodeStatusVisual — fallback / sentinel", () => {
  it("the sentinel value resolves to the defined fallback (no crash, no undefined labelKey)", () => {
    const visual = resolveNodeStatusVisual("idea", STATUS_UNKNOWN_SENTINEL);
    expect(visual).toEqual(UNKNOWN_FALLBACK);
  });

  it("an empty status string resolves to the fallback", () => {
    const visual = resolveNodeStatusVisual("task", "");
    expect(visual).toEqual(UNKNOWN_FALLBACK);
  });

  it("an unmapped status value (per type) resolves to the fallback for every node type", () => {
    for (const type of TYPES) {
      const visual = resolveNodeStatusVisual(type, "definitely_not_a_real_value_xyz");
      expect(visual).toEqual(UNKNOWN_FALLBACK);
    }
  });

  it("a status of another kind resolves to the fallback", () => {
    expect(resolveNodeStatusVisual("task", "approved")).toEqual(UNKNOWN_FALLBACK);
    expect(resolveNodeStatusVisual("proposal", "in_progress")).toEqual(UNKNOWN_FALLBACK);
  });

  it("the fallback is a neutral pill with the label for an unknown status", () => {
    expect(UNKNOWN_FALLBACK).toEqual({
      labelKey: "graph.status.unknown",
      colors: { surface: "bg-secondary", text: "text-muted-foreground", outline: "border-border" },
      shape: "pill",
    });
  });
});
