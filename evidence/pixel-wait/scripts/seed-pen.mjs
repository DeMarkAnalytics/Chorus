// The roster of the pictures already in docs/design.pen (Juno waits on a machine), so the frames' text stays true.
import { sql } from "./lib.mjs";
import { readFileSync } from "node:fs";
const [me, co] = sql(`SELECT uuid, "companyUuid" FROM "User" LIMIT 1;`).trim().split("|");
console.log(sql(readFileSync(new URL("./seed-pen.sql", import.meta.url), "utf8"), [`co=${co}`, `me=${me}`]));
