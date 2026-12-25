import { launch, sql } from "./lib.mjs";
import { readFileSync } from "node:fs";
// Logging in creates the default user and its company.
const { browser } = await launch();
await browser.close();
const [me, co] = sql(`SELECT uuid, "companyUuid" FROM "User" LIMIT 1;`).trim().split("|");
console.log(sql(readFileSync(new URL("./seed.sql", import.meta.url), "utf8"), [`co=${co}`, `me=${me}`]));
