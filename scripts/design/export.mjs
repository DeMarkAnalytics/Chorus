#!/usr/bin/env node
// Copies the OpenPencil design documents into the repo as .fig files, at a release. See README.md.
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { exportDocuments, leftBehind, readList, releaseNotes, resultLine, serverOrigin, writeList } from "./lib/export.mjs";
import { reasons, repo, shown } from "./lib/report.mjs";

const progress = { written: 0, recorded: 0 };

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: "string", default: join(repo, "docs/design/documents.json") },
      server: { type: "string" },
      "token-file": { type: "string" },
      notes: { type: "boolean", default: false },
    },
  });
  const list = await readList(values.list);
  const folder = resolve(dirname(values.list));
  const notes = () => releaseNotes(list, shown(folder));
  if (list.documents.length === 0) return console.log(`${shown(values.list)} lists no documents yet, so there is nothing to copy.`);
  if (values.notes) return console.log(notes());
  for (const name of ["server", "token-file"]) if (!values[name]) throw new Error(`Missing --${name}`);
  const server = serverOrigin(values.server);
  if (!server) throw new Error("--server is the address of OpenPencil, such as https://design.example, with no user name or password in it");
  // Loaded here, so the two cases above need no OpenPencil packages.
  const { connect } = await import("./lib/cloud.mjs");
  const { refuseServer, withoutLibraryLocations } = await import("./lib/clean.mjs");
  const { sameDesign } = await import("./lib/compare.mjs");
  const { downloadCloudDocument } = await import("@open-pencil/cloud/client");
  const { writeFileAtomic } = await import("@open-pencil/core/node/fs");
  // Before the token is sent anywhere, so whoever runs this sees where it goes.
  console.log(`Copying from ${server}`);
  const cloud = await connect(server, values["token-file"]);
  const results = await exportDocuments(cloud, list, folder, {
    download: (saved) => downloadCloudDocument(saved, fetch),
    clean: withoutLibraryLocations,
    sameDesign,
    check: (bytes) => refuseServer(bytes, server),
    write: writeFileAtomic,
    onChanged: () => writeList(values.list, list, writeFileAtomic),
    progress,
  });
  for (const result of results) console.log(resultLine(result));
  console.log(`\nFor the release notes:\n\n${notes()}`);
}

main().catch((error) => {
  console.error(reasons(error));
  console.error(leftBehind(progress));
  process.exitCode = 1;
});
