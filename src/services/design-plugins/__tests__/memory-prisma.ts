// Minimal in-memory stand-in for the three tables the config/credential services touch.
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => (v && typeof v === "object" && "in" in v ? v.in.includes(row[k]) : row[k] === v));
}

function table(compound?: string[]) {
  let rows: Row[] = [];
  const keyOf = (where: Row) => {
    const [name] = Object.keys(where);
    return compound && name === compound.join("_") ? where[name] : where;
  };
  return {
    reset() { rows = []; },
    all: () => rows,
    seed(row: Row) { rows.push({ updatedAt: new Date(), ...row }); },
    async findUnique({ where }: { where: Row }) { return rows.find((r) => matches(r, keyOf(where))) ?? null; },
    async findMany({ where }: { where?: Row } = {}) { return rows.filter((r) => matches(r, where)); },
    async upsert({ where, create, update }: { where: Row; create: Row; update: Row }) {
      const found = rows.find((r) => matches(r, keyOf(where)));
      if (found) return Object.assign(found, update, { updatedAt: new Date() });
      const row = { uuid: `row-${rows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...create };
      rows.push(row);
      return row;
    },
    async deleteMany({ where }: { where: Row }) {
      const before = rows.length;
      rows = rows.filter((r) => !matches(r, where));
      return { count: before - rows.length };
    },
  };
}

export const memoryPrisma = {
  designPluginConfig: table(["companyUuid", "providerId"]),
  designCredential: table(["companyUuid", "providerId", "actorType", "actorUuid"]),
  user: table(),
  agent: table(),
};

export function resetMemoryPrisma() {
  for (const t of Object.values(memoryPrisma)) t.reset();
}
