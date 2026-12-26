import { vi } from "vitest";

// Stateful query/transaction fixture. Services, permission resolution, previews,
// API wrappers and mutations remain real; only persistence/event adapters vary.
type Row = Record<string, any>;
const tables = ["projectGroup", "projectGroupMember", "project", "projectMember", "user", "task", "idea", "proposal", "activity", "comment", "agentInstance", "projectAgentCwdPreference", "designLink"] as const;
type Table = typeof tables[number];
type State = Record<Table, Row[]>;
const empty = () => Object.fromEntries(tables.map((t) => [t, []])) as unknown as State;
export const fixture = {
  state: empty(), locks: [] as { table: string; uuid: string; companyUuid: string }[], contentLocks: [] as string[],
  writes: [] as { table: string; data: Row }[], events: [] as { type: string; data: Row; inTransaction: boolean }[],
  inTransaction: false, onLock: null as null | (() => void), failWrite: null as string | null,
  prisma: {} as Record<string, any>, sequence: 0,
  reset() {
    this.state = empty(); this.locks = []; this.contentLocks = []; this.writes = []; this.events = [];
    this.inTransaction = false; this.onLock = null; this.failWrite = null; this.sequence = 0;
    for (const [index, uuid] of ["admin", "editor", "viewer", "local", "outside"].entries()) {
      this.state.user.push({ id: index + 1, uuid, companyUuid: "c", name: uuid, email: `${uuid}@test.local`, status: "active", deletedAt: null, createdAt: new Date("2025-01-01T00:00:00Z") });
    }
  },
};

function matches(table: Table, row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (expected === undefined) return true;
    if (key === "AND") return (Array.isArray(expected) ? expected : [expected]).every((w: Row) => matches(table, row, w));
    if (key === "OR") return expected.some((w: Row) => matches(table, row, w));
    if (key === "NOT") return (Array.isArray(expected) ? expected : [expected]).every((w: Row) => !matches(table, row, w));
    if (key === "groupUuid_userUuid" || key === "projectUuid_userUuid") return matches(table, row, expected);
    if (key === "members") {
      const memberTable = table === "project" ? "projectMember" : "projectGroupMember";
      const link = table === "project" ? "projectUuid" : "groupUuid";
      return matchesRelation(memberTable, fixture.state[memberTable].filter((m) => m[link] === row.uuid), expected);
    }
    if (key === "parent" && table === "idea") {
      const parent = fixture.state.idea.find((i) => i.uuid === row.parentUuid);
      return !!parent && matches("idea", parent, expected);
    }
    if (key === "projects") return matchesRelation("project", fixture.state.project.filter((p) => p.groupUuid === row.uuid), expected);
    if (key === "group") {
      const group = fixture.state.projectGroup.find((g) => g.uuid === row.groupUuid);
      if (expected === null) return !group;
      if ("is" in expected) return expected.is === null ? !group : !!group && matches("projectGroup", group, expected.is);
      if ("isNot" in expected) return expected.isNot === null ? !!group : !group || !matches("projectGroup", group, expected.isNot);
      return !!group && matches("projectGroup", group, expected);
    }
    if (expected !== null && typeof expected === "object") {
      if ("in" in expected) return expected.in.includes(row[key]);
      if ("not" in expected) return row[key] !== expected.not;
      if ("gte" in expected) return row[key] >= expected.gte;
    }
    return row[key] === expected;
  });
}
function matchesRelation(table: Table, related: Row[], filter: Row): boolean {
  return Object.entries(filter).every(([operator, where]) => {
    if (operator === "some") return related.some((row) => matches(table, row, where));
    if (operator === "none") return !related.some((row) => matches(table, row, where));
    if (operator === "every") return related.every((row) => matches(table, row, where));
    throw new Error(`Unsupported relation filter: ${operator}`);
  });
}
function ordered(rows: Row[], orderBy?: Row | Row[]): Row[] {
  const orders = (Array.isArray(orderBy) ? orderBy : [orderBy]).filter(Boolean) as Row[];
  return [...rows].sort((a, b) => {
    for (const order of orders) {
      for (const [key, spec] of Object.entries(order)) {
        const { sort, nulls } = typeof spec === "string" ? { sort: spec, nulls: undefined } : spec;
        const [x, y] = [a[key] ?? null, b[key] ?? null];
        if (x === null || y === null) {
          if (x === y) continue;
          // Postgres default: NULLs sort as largest unless `nulls` says otherwise.
          const nullFirst = nulls ? nulls === "first" : sort === "desc";
          return (x === null) === nullFirst ? -1 : 1;
        }
        const comparison = x < y ? -1 : x > y ? 1 : 0;
        if (comparison) return comparison * (sort === "desc" ? -1 : 1);
      }
    }
    return 0;
  });
}
function write(table: Table, data: Row) {
  fixture.writes.push({ table, data: structuredClone(data) });
  if (fixture.failWrite === table) throw new Error(`forced ${table} failure`);
}
// Emulates relationMode="prisma": Project → Idea cascades, IdeaLineage is Restrict.
function cascadeProjectDelete(deleted: Row[]) {
  const projectUuids = new Set(deleted.map((p) => p.uuid));
  const ideaUuids = new Set(fixture.state.idea.filter((i) => projectUuids.has(i.projectUuid)).map((i) => i.uuid));
  if (fixture.state.idea.some((i) => i.parentUuid && ideaUuids.has(i.parentUuid))) {
    throw Object.assign(new Error("The change you are trying to make would violate the required relation 'IdeaLineage' between the `Idea` and `Idea` models."), { code: "P2014" });
  }
  fixture.state.idea = fixture.state.idea.filter((i) => !ideaUuids.has(i.uuid));
}
function update(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === "object" && "increment" in value ? row[key] + value.increment : value;
  if (!("updatedAt" in data)) row.updatedAt = new Date();
  return structuredClone(row);
}
for (const table of tables) {
  const rows = (where?: Row) => fixture.state[table].filter((r) => matches(table, r, where));
  fixture.prisma[table] = {
    findFirst: vi.fn(async ({ where, orderBy }: Row = {}) => structuredClone(ordered(rows(where), orderBy)[0] ?? null)),
    findUnique: vi.fn(async ({ where }: Row) => structuredClone(rows(where)[0] ?? null)),
    findMany: vi.fn(async ({ where, orderBy, take }: Row = {}) => {
      let found = structuredClone(ordered(rows(where), orderBy));
      if (take !== undefined) found = found.slice(0, take);
      return found;
    }),
    count: vi.fn(async ({ where }: Row) => rows(where).length),
    create: vi.fn(async ({ data }: Row) => {
      write(table, data);
      const row = { uuid: `${table}-${++fixture.sequence}`, createdAt: new Date(), updatedAt: new Date(), accessVersion: 0, description: null, ...data };
      fixture.state[table].push(row); return structuredClone(row);
    }),
    update: vi.fn(async ({ where, data }: Row) => {
      write(table, data); const row = rows(where)[0]; if (!row) throw new Error("missing row"); return update(row, data);
    }),
    updateMany: vi.fn(async ({ where, data }: Row) => { write(table, data); const found = rows(where); found.forEach((r) => update(r, data)); return { count: found.length }; }),
    delete: vi.fn(async ({ where }: Row) => { write(table, { delete: true }); const row = rows(where)[0]; if (table === "project" && row) cascadeProjectDelete([row]); fixture.state[table] = fixture.state[table].filter((r) => r !== row); return row; }),
    deleteMany: vi.fn(async ({ where }: Row) => { write(table, { delete: true }); const found = rows(where); if (table === "project") cascadeProjectDelete(found); fixture.state[table] = fixture.state[table].filter((r) => !found.includes(r)); return { count: found.length }; }),
    upsert: vi.fn(async ({ where, create, update: data }: Row) => {
      const existing = rows(where)[0];
      return existing ? fixture.prisma[table].update({ where, data }) : fixture.prisma[table].create({ data: create });
    }),
    groupBy: vi.fn(async ({ where, by }: Row) => {
      const counts = new Map<string, number>();
      rows(where).forEach((r) => counts.set(r[by[0]], (counts.get(r[by[0]]) ?? 0) + 1));
      return [...counts].map(([key, count]) => ({ [by[0]]: key, _count: { _all: count } }));
    }),
  };
}
let baseline: State;
fixture.prisma.$queryRaw = vi.fn(async (strings: TemplateStringsArray, ...values: string[]) => {
  // Rows inside a project are locked by project, so they have no uuid to record.
  const contents = /FROM "(Proposal|Idea|Task)"/.exec(strings.join(""))?.[1];
  if (contents) { fixture.contentLocks.push(contents); return []; }
  fixture.locks.push({ table: strings.join("").includes('"ProjectGroup"') ? "group" : "project", uuid: values[0], companyUuid: values[1] });
  if (fixture.onLock) { const hook = fixture.onLock; fixture.onLock = null; hook(); baseline = structuredClone(fixture.state); }
  return [];
});
fixture.prisma.$transaction = vi.fn(async (fn: (client: typeof fixture.prisma) => Promise<any>) => {
  baseline = structuredClone(fixture.state); fixture.inTransaction = true;
  try { return await fn(fixture.prisma); }
  catch (error) { fixture.state = baseline; throw error; }
  finally { fixture.inTransaction = false; }
});
export const events = {
  emitChange: vi.fn((data: Row) => fixture.events.push({ type: "change", data, inTransaction: fixture.inTransaction })),
  emitProjectAccessChanged: vi.fn((data: Row) => fixture.events.push({ type: "access", data, inTransaction: fixture.inTransaction })),
  emit: vi.fn(),
};
// One time for every seeded row: lists sort by it, so a clock tick between two rows would reorder them.
const SEEDED_AT = new Date("2025-01-01T00:00:00Z");
export function group(uuid = "g", visibility = "private", initialized = true) {
  fixture.state.projectGroup.push({ id: 1, uuid, companyUuid: "c", name: uuid, description: "group", visibility, createdByUuid: initialized ? "admin" : null, accessVersion: initialized ? 1 : 0, sortOrder: null, createdAt: SEEDED_AT, updatedAt: SEEDED_AT });
  if (initialized) groupMember(uuid, "admin", "admin");
  return uuid;
}
export function groupMember(groupUuid: string, userUuid: string, role: string) {
  fixture.state.projectGroupMember.push({ uuid: `${groupUuid}-${userUuid}`, companyUuid: "c", groupUuid, userUuid, role, addedByUuid: "admin", createdAt: SEEDED_AT, updatedAt: SEEDED_AT });
}
export function project(uuid = "p", groupUuid: string | null = "g", visibility = "private") {
  fixture.state.project.push({ id: 1, uuid, companyUuid: "c", name: uuid, description: "project", visibility, groupUuid, createdByUuid: null, sortOrder: null, createdAt: SEEDED_AT, updatedAt: SEEDED_AT });
  return uuid;
}
export function localMember(projectUuid: string, userUuid: string, role: string) {
  fixture.state.projectMember.push({ uuid: `${projectUuid}-${userUuid}`, companyUuid: "c", projectUuid, userUuid, role, addedByUuid: "admin", createdAt: SEEDED_AT, updatedAt: SEEDED_AT });
}
export function idea(uuid: string, projectUuid: string, parentUuid: string | null = null, companyUuid = "c") {
  fixture.state.idea.push({ id: 1, uuid, companyUuid, projectUuid, title: uuid, parentUuid, createdByUuid: "admin", createdAt: SEEDED_AT, updatedAt: SEEDED_AT });
  return uuid;
}
export const auth = (actorUuid = "admin") => ({ type: "user" as const, companyUuid: "c", actorUuid });
