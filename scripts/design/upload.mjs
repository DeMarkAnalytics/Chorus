#!/usr/bin/env node
// Uploads what convert.mjs wrote to an OpenPencil workspace and publishes the UI Kit. See README.md.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { connect, planUpload, uploadAll } from "./lib/cloud.mjs";
import { KIT_AREA } from "./lib/pen.mjs";

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: "string" },
      server: { type: "string" },
      workspace: { type: "string" },
      "token-file": { type: "string" },
      replace: { type: "boolean", default: false },
    },
  });
  for (const name of ["from", "server", "workspace", "token-file"])
    if (!values[name]) throw new Error(`Missing --${name}`);
  const mappingPath = join(values.from, "mapping.json");
  const mapping = JSON.parse(await readFile(mappingPath, "utf8"));
  const documents = mapping.documents.map((d) => ({
    area: d.area,
    title: d.title,
    kit: d.area === KIT_AREA,
    path: join(values.from, d.file),
  }));
  const cloud = await connect(values.server, values["token-file"]);
  const plan = await planUpload(cloud, values.workspace, documents, { replace: values.replace, ...mapping.library });
  const libraryJSON = await readFile(join(values.from, mapping.library.file), "utf8");
  const uploaded = { ...mapping.uploaded };
  await uploadAll(cloud, values.server, values.workspace, plan, libraryJSON, uploaded, async (document) => {
    // Written as it goes, so a failed run still says what is already on the server.
    await writeFile(mappingPath, `${JSON.stringify({ ...mapping, uploaded }, null, 2)}\n`);
    console.log(`${document.title}: ${uploaded[document.area].url}`);
  });
}

/** The client reports that a connection failed, and only the cause says why, such as an unknown certificate. */
function reasons(error) {
  const messages = [];
  for (let e = error; e instanceof Error; e = e.cause) messages.push(e.message);
  return [...new Set(messages.filter(Boolean))].join(": ");
}

main().catch((error) => {
  console.error(reasons(error));
  process.exitCode = 1;
});
