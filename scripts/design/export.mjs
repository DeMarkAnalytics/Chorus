#!/usr/bin/env node
// Copies the OpenPencil design documents into the repo as .fig files, at a release. See README.md.
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { exportDocuments, readList, releaseNotes, today, writeList } from "./lib/export.mjs";

const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: "string", default: join(here, "../../docs/design/documents.json") },
      out: { type: "string" },
      server: { type: "string" },
      "token-file": { type: "string" },
      notes: { type: "boolean", default: false },
    },
  });
  const list = await readList(values.list);
  const folder = resolve(values.out ?? dirname(values.list));
  const inRepo = relative(join(here, "../.."), folder);
  const notes = () => releaseNotes(list, inRepo.startsWith("..") ? folder : inRepo);
  if (list.documents.length === 0) return console.log(`${values.list} lists no documents yet, so there is nothing to copy.`);
  if (values.notes) return console.log(notes());
  if (!values["token-file"]) throw new Error("Missing --token-file");
  // Loaded here, so the two cases above need no OpenPencil packages.
  const { connect, reasons } = await import("./lib/cloud.mjs");
  const { downloadCloudDocument } = await import("@open-pencil/cloud/client");
  const server = values.server ?? list.server;
  const cloud = await connect(server, values["token-file"]).catch((error) => {
    throw new Error(`${error.message}\nNo copy was changed.`);
  });
  const results = await exportDocuments(cloud, list, folder, {
    today: today(),
    download: (saved) => downloadCloudDocument(saved, fetch),
    onCopied: () => writeList(values.list, list),
  }).catch((error) => {
    throw new Error(`${reasons(error)}\nCopies written before this one are recorded in ${values.list}. Run the export again to finish.`);
  });
  for (const { title, file, copied } of results) console.log(`${title}: ${copied ? `wrote ${file}` : "unchanged, skipped"}`);
  console.log(`\nFor the release notes:\n\n${notes()}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
