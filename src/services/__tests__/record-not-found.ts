/** What Prisma throws when no row matches the `where` of an `update`. */
export const recordNotFound = Object.assign(new Error("No record was found for an update."), { code: "P2025" });
