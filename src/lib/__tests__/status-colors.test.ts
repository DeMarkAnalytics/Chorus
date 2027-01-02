import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import colors from "../../../public/brand/colors.json";
import { ICON_COLORS, nameIconColors } from "@/lib/icon-colors";
import { IDEA_GROUP_COLORS, IDEA_STATUS_COLORS, PROPOSAL_STATUS_COLORS, TASK_STATUS_COLORS, statusColors, statusPill } from "@/lib/status-colors";

const roleOf = (className: string) => className.replace(/^(?:bg|text|border|outline)-/, "");
const statusesInSchema = (model: string) => {
  const schema = readFileSync(path.resolve(__dirname, "../../../prisma/schema.prisma"), "utf8");
  const [, comment] = new RegExp(`\\nmodel ${model} \\{[\\s\\S]*?\\n\\s+status [^\\n]*// ([a-z_ |]+)`).exec(schema)!;
  return comment.split("|").map((status) => status.trim());
};

describe("status colors", () => {
  it("use only roles of the color list", () => {
    const all = [TASK_STATUS_COLORS, PROPOSAL_STATUS_COLORS, IDEA_STATUS_COLORS, IDEA_GROUP_COLORS].flatMap((list) => Object.values(list));
    const roles = all.flatMap(({ surface, text, outline }) => [surface, text, outline]).map(roleOf);
    expect(roles.filter((role) => !Object.hasOwn(colors.roles, role))).toEqual([]);
  });

  it("have every status of a task, each with its own family", () => {
    expect(Object.keys(TASK_STATUS_COLORS)).toEqual(statusesInSchema("Task"));
    for (const [status, { surface, text, outline }] of Object.entries(TASK_STATUS_COLORS)) {
      const family = `status-${status.replaceAll("_", "-")}`;
      expect([surface, text, outline]).toEqual([`bg-${family}-surface`, `text-${family}-text`, `border-${family}-border`]);
    }
  });

  it("have every status of a proposal", () => {
    expect(Object.fromEntries(Object.keys(PROPOSAL_STATUS_COLORS).map((status) => [status, statusPill("proposal", status)]))).toEqual({
      draft: "bg-secondary text-muted-foreground border-border",
      pending: "bg-warning-surface text-warning-text border-warning-border",
      approved: "bg-success-surface text-success-text border-success-border",
      closed: "bg-status-closed-surface text-status-closed-text border-status-closed-border",
    });
  });

  it("show who has to act on an idea", () => {
    expect(statusPill("idea", "open")).toBe("bg-secondary text-muted-foreground border-border");
    for (const status of ["done", "closed"]) expect(statusPill("idea", status)).toBe(`bg-status-${status}-surface text-status-${status}-text border-status-${status}-border`);
    for (const status of ["researching", "planning", "building"]) expect(statusPill("idea", status)).toBe("bg-info-surface text-info-text border-info-border");
    for (const status of ["answer_questions", "review_proposal", "verify_work"]) expect(statusPill("idea", status)).toBe("bg-warning-surface text-warning-text border-warning-border");
  });

  it("give a group of the idea tracker the color of its ideas", () => {
    expect(Object.fromEntries(Object.keys(IDEA_GROUP_COLORS).map((group) => [group, statusPill("idea_group", group)]))).toEqual({
      todo: statusPill("idea", "open"),
      in_progress: statusPill("idea", "researching"),
      human_conduct_required: statusPill("idea", "answer_questions"),
      done: statusPill("idea", "done"),
    });
    expect(statusColors("idea_group", "elaborating")).toBe(IDEA_GROUP_COLORS.todo);
  });

  it("are neutral for a status that is not known", () => {
    for (const status of ["revised", "constructor", "", null, undefined]) expect(statusColors("proposal", status)).toBe(PROPOSAL_STATUS_COLORS.draft);
  });
});

describe("icon colors", () => {
  it("are the eight pairs of the color list", () => {
    ICON_COLORS.forEach(({ surface, text, outline, variables }, index) => {
      const pair = `icon-${index + 1}`;
      expect([surface, text, outline]).toEqual([`bg-${pair}-surface`, `text-${pair}-text`, `outline-${pair}-text`]);
      expect(variables).toEqual({ surface: `var(--${pair}-surface)`, text: `var(--${pair}-text)` });
      expect(colors.roles).toHaveProperty(`${pair}-surface`);
    });
    expect(ICON_COLORS).toHaveLength(8);
  });

  it("belong to a name, and all eight are used", () => {
    expect(nameIconColors("Scout")).toBe(nameIconColors("Scout"));
    const names = Array.from({ length: 200 }, (_, index) => `Agent ${index}`);
    expect(new Set(names.map(nameIconColors)).size).toBe(8);
  });
});
