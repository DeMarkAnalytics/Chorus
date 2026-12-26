import { recordNotFound } from "../../__tests__/record-not-found";
// Minimal in-memory stand-in for the tables the design-plugin services touch.
// `select` is honoured (a query without one returns the full row, image bytes included), so a leaked `image` shows up in tests.
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

type Relations = Record<string, { table: () => ReturnType<typeof table>; key: string }>;

function table(compound?: string[], relations: Relations = {}, onDelete?: (rows: Row[]) => void) {
  let rows: Row[] = [];
  let seq = 0;

  function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([k, v]) => {
      if (k === "OR") return v.some((condition: Row) => matches(row, condition));
      if (v instanceof Date) return row[k]?.getTime() === v.getTime();
      if (relations[k]) {
        const parent = relations[k].table().all().find((p) => p.uuid === row[relations[k].key]);
        return !!parent && matches(parent, v);
      }
      if (v && typeof v === "object" && !(v instanceof Date)) {
        if ("lt" in v) return row[k] != null && row[k] < v.lt;
        if ("in" in v) return v.in.includes(row[k]);
        if ("not" in v) return row[k] !== v.not;
      }
      return v === null ? row[k] == null : row[k] === v;
    });
  }
  const keyOf = (where: Row) => {
    const [name] = Object.keys(where);
    return compound && name === compound.join("_") ? where[name] : where;
  };
  function project(row: Row, select?: Row): Row {
    if (!select) return row;
    const out: Row = {};
    for (const [k, v] of Object.entries(select)) {
      if (v === true) out[k] = row[k];
      else if (v && relations[k]) {
        const parent = relations[k].table().all().find((p) => p.uuid === row[relations[k].key]);
        out[k] = parent ? relations[k].table().project(parent, (v as Row).select) : null;
      }
    }
    return out;
  }
  function sorted(found: Row[], orderBy?: Row) {
    if (!orderBy) return found;
    const [[key, dir]] = Object.entries(orderBy);
    return [...found].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : a.seq - b.seq) * (dir === "desc" ? -1 : 1));
  }
  const api = {
    reset() { rows = []; seq = 0; },
    all: () => rows,
    project,
    seed(row: Row) { rows.push({ uuid: `row-${rows.length + 1}`, createdAt: new Date(1_800_000_000_000 + ++seq * 1000), seq, updatedAt: new Date(), ...row }); return rows[rows.length - 1]; },
    async findUnique({ where, select }: { where: Row; select?: Row }) { const r = rows.find((x) => matches(x, keyOf(where))); return r ? project(r, select) : null; },
    async findFirst({ where, select }: { where?: Row; select?: Row } = {}) { const r = rows.find((x) => matches(x, where)); return r ? project(r, select) : null; },
    async findMany({ where, orderBy, take, distinct, select }: { where?: Row; orderBy?: Row; take?: number; distinct?: string[]; select?: Row } = {}) {
      let found = sorted(rows.filter((r) => matches(r, where)), orderBy);
      if (distinct) {
        const seen = new Set<string>();
        found = found.filter((r) => { const k = distinct.map((d) => r[d]).join("|"); if (seen.has(k)) return false; seen.add(k); return true; });
      }
      if (take !== undefined) found = found.slice(0, take);
      return found.map((r) => project(r, select));
    },
    async count({ where }: { where?: Row } = {}) { return rows.filter((r) => matches(r, where)).length; },
    async create({ data, select }: { data: Row; select?: Row }) { return project(api.seed({ ...data }), select); },
    async upsert({ where, create, update }: { where: Row; create: Row; update: Row }) {
      const found = rows.find((r) => matches(r, keyOf(where)));
      if (found) return Object.assign(found, update, { updatedAt: new Date() });
      return api.seed({ ...create });
    },
    async update({ where, data, select }: { where: Row; data: Row; select?: Row }) {
      const found = rows.find((r) => matches(r, where));
      if (!found) throw recordNotFound;
      return project(Object.assign(found, data), select);
    },
    async updateMany({ where, data }: { where: Row; data: Row }) {
      const found = rows.filter((r) => matches(r, where));
      for (const row of found) Object.assign(row, data);
      return { count: found.length };
    },
    async deleteMany({ where }: { where: Row }) {
      const gone = rows.filter((r) => matches(r, where));
      rows = rows.filter((r) => !gone.includes(r));
      onDelete?.(gone);
      return { count: gone.length };
    },
  };
  return api;
}

// Deleting a link cascades to its snapshots, as the schema's onDelete: Cascade does.
const designSnapshot: ReturnType<typeof table> = table(undefined, { link: { table: () => designLink, key: "linkUuid" } });
const designLink: ReturnType<typeof table> = table(undefined, {}, (gone) => {
  const uuids = new Set(gone.map((l) => l.uuid));
  const doomed = designSnapshot.all().filter((s) => uuids.has(s.linkUuid));
  if (doomed.length) void designSnapshot.deleteMany({ where: { uuid: { in: doomed.map((s) => s.uuid) } } });
});

const tables = {
  designPluginConfig: table(["companyUuid", "providerId"]),
  designCredential: table(["companyUuid", "providerId", "actorType", "actorUuid"]),
  designLink,
  designSnapshot,
  proposal: table(),
  user: table(),
  agent: table(),
};

type RawQuery = { $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<{ uuid: string; projectUuid: string }[]> };

export const memoryPrisma = {
  ...tables,
  // Single-threaded, so a transaction is just the callback over the same tables and a row lock is a no-op.
  async $transaction<T>(fn: (tx: typeof tables & RawQuery) => Promise<T>) { return fn(memoryPrisma); },
  // A DesignLink lock finds the row only while it exists; a Proposal/Document lock reports `lockedProjectUuid`.
  // The snapshot summary query gives the newest snapshot of each link, of the pinned successful ones when it asks for those.
  async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<{ uuid: string; projectUuid: string }[]> {
    const sql = strings.join("?");
    if (sql.includes('"DesignSnapshot"')) {
      const links = new Set(values[0] as string[]);
      const pinnedOnly = sql.includes('"pinned"');
      const newest = new Map<unknown, Row>();
      for (const s of designSnapshot.all()) {
        if (!links.has(s.linkUuid) || (pinnedOnly && !(s.pinned === true && (s.error ?? null) === null))) continue;
        const best = newest.get(s.linkUuid);
        if (!best || s.createdAt > best.createdAt || (+s.createdAt === +best.createdAt && s.seq > best.seq)) newest.set(s.linkUuid, s);
      }
      return [...newest.values()].map((s) => ({ uuid: s.uuid as string, projectUuid: "" }));
    }
    if (strings.join("?").includes('"DesignLink"')) return designLink.all().filter((l) => l.uuid === values[0]).map((l) => ({ uuid: l.uuid as string, projectUuid: l.projectUuid as string }));
    return [{ uuid: String(values[0]), projectUuid: lockedProject.uuid }];
  },
};

export const lockedProject = { uuid: "proj-1" };

export function resetMemoryPrisma() {
  lockedProject.uuid = "proj-1";
  for (const t of Object.values(tables)) t.reset();
}
