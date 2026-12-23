#!/usr/bin/env node
// Copies the OpenPencil design documents into the repo as .fig files, at a release. See README.md.
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { exportDocuments, readList, releaseNotes, writeList } from "./lib/export.mjs";
import { reasons, repo, shown } from "./lib/report.mjs";

let copies = 0;

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: "string", default: join(repo, "docs/design/documents.json") },
      "token-file": { type: "string" },
      notes: { type: "boolean", default: false },
    },
  });
  const list = await readList(values.list);
  const folder = resolve(dirname(values.list));
  const notes = () => releaseNotes(list, shown(folder));
  if (list.documents.length === 0) return console.log(`${shown(values.list)} lists no documents yet, so there is nothing to copy.`);
  if (values.notes) return console.log(notes());
  if (!values["token-file"]) throw new Error("Missing --token-file");
  // Loaded here, so the two cases above need no OpenPencil packages.
  const { connect } = await import("./lib/cloud.mjs");
  const { downloadCloudDocument } = await import("@open-pencil/cloud/client");
  const { writeFileAtomic } = await import("@open-pencil/core/node/fs");
  // Before the token is sent anywhere: the address comes from a file a branch can change.
  console.log(`Copying from ${list.server}`);
  const cloud = await connect(list.server, values["token-file"]);
  const results = await exportDocuments(cloud, list, folder, {
    download: (saved) => downloadCloudDocument(saved, fetch),
    write: writeFileAtomic,
    onCopied: async () => {
      await writeList(values.list, list, writeFileAtomic);
      copies += 1;
    },
  });
  for (const { title, file, copied } of results) console.log(`${title}: ${copied ? `wrote ${file}` : "unchanged, skipped"}`);
  console.log(`\nFor the release notes:\n\n${notes()}`);
}

main().catch((error) => {
  console.error(reasons(error));
  console.error(copies === 0 ? "No copy was changed." : `Copies written before this: ${copies}. They are recorded, so run the export again to finish.`);
  process.exitCode = 1;
});
