import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { convertDesign } from "../convert.mjs";
import { fixture } from "./helpers.mjs";

const started = vi.hoisted(() => []);
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal();
  const fork = (_path, options) => {
    const child = actual.fork(new URL("../__fixtures__/document-stub.mjs", import.meta.url), options);
    const send = child.send.bind(child);
    child.send = (job) => {
      started.push({ title: job.title, child });
      return send(job);
    };
    return child;
  };
  return { ...actual, fork };
});

describe("convertDesign when a document fails", () => {
  let root;
  const titles = () => started.map(({ title }) => title);
  /** The processes that still exist. One that ended but was not collected yet counts too. */
  const running = () =>
    started.filter(({ child }) => {
      try {
        return process.kill(child.pid, 0);
      } catch {
        return false;
      }
    });

  beforeEach(async () => {
    started.length = 0;
    root = await mkdtemp(join(tmpdir(), "design-convert-failure-"));
  });
  afterEach(async () => {
    for (const { child } of running()) child.kill("SIGKILL");
    await rm(root, { recursive: true });
  });

  /** Converts a kit and one area per title. */
  const convert = async (kit, areas, jobs) => {
    const doc = JSON.parse(await readFile(fixture("small.pen"), "utf8"));
    const frame = (id) => ({ type: "frame", id, name: id, width: 10, height: 10, children: [] });
    const move = (id, area) => [id, { name: id, area, action: "move" }];
    const ids = areas.map((_, index) => `area${index}`);
    const map = {
      areas: { "ui-kit": kit, ...Object.fromEntries(ids.map((id, index) => [id, areas[index]])) },
      frames: Object.fromEntries([move("kitChip", "ui-kit"), ...ids.map((id) => move(id, id))]),
    };
    const chip = doc.children.find((node) => node.id === "kitChip");
    await writeFile(join(root, "a.pen"), JSON.stringify({ ...doc, children: [chip, ...ids.map(frame)] }));
    await writeFile(join(root, "map.json"), JSON.stringify(map));
    return convertDesign({ pen: join(root, "a.pen"), map: join(root, "map.json"), out: join(root, "out"), jobs });
  };

  it("stops the areas that still run, starts no more, and reports the area that failed first", async () => {
    await expect(convert("Works", ["Waits", "Fails", "Works"], 2)).rejects.toThrow("Fails: it broke");
    expect(running()).toEqual([]);
    expect(titles()).toEqual(["Works", "Waits", "Fails"]);
  });

  it("does the same when an area's process ends without a reply", async () => {
    await expect(convert("Works", ["Waits", "Dies", "Works"], 2)).rejects.toThrow("Dies: the conversion process stopped (exit 3)");
    expect(running()).toEqual([]);
    expect(titles()).toEqual(["Works", "Waits", "Dies"]);
  });

  it("starts no area when the kit fails, and leaves no process behind", async () => {
    await expect(convert("Fails", ["Works"])).rejects.toThrow("Fails: it broke");
    expect(running()).toEqual([]);
    expect(titles()).toEqual(["Fails"]);
  });
});
