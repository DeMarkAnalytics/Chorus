import { createRequire } from "node:module";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

const { toolsDir, bytes } = workerData;
const local = createRequire(join(toolsDir, "package.json"));
const { BUILTIN_IO_FORMATS, IORegistry } = await import(local.resolve("@open-pencil/core/io"));
const { populateAllFigPages } = await import(local.resolve("@open-pencil/core/io/formats/fig"));
const { graph } = await new IORegistry(BUILTIN_IO_FORMATS).readDocument({ name: "download.fig", data: bytes });
populateAllFigPages(graph);
parentPort.postMessage([...graph.getAllNodes()].filter(n => n.id !== graph.rootId)
  .map(({ id, type, name, x, y, width, height, text }) => ({ id, type, name, x, y, width, height, text })));
