import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";

it("counts each dashboard chunk and each per-scale sprite once", () => {
  const root = mkdtempSync(join(tmpdir(), "pixel-view-budget-"));
  const write = (path, contents) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  const writeJson = (path, contents) => write(path, JSON.stringify(contents));
  const shared = "shared runtime";
  const iso = "isometric dashboard";
  const flat = "flat dashboard";
  const isoBytes = gzipSync(shared, { level: 9 }).length + gzipSync(iso, { level: 9 }).length;
  const flatBytes = gzipSync(shared, { level: 9 }).length + gzipSync(flat, { level: 9 }).length;

  try {
    for (const [build, page] of [["iso", iso], ["flat", flat]]) {
      writeJson(`${build}/app-build-manifest.json`, { pages: {
        "/layout": ["shared.js", "layout.css"],
        "/(dashboard)/layout": ["shared.js"],
        "/(dashboard)/projects/[uuid]/layout": ["shared.js"],
        "/(dashboard)/projects/[uuid]/dashboard/page": ["shared.js", "dashboard.js"],
        "/login/page": ["login.js"],
      } });
      write(`${build}/shared.js`, shared);
      write(`${build}/dashboard.js`, page);
      write(`${build}/layout.css`, "body {}");
      write(`${build}/login.js`, "unrelated login chunk");
    }

    const characters = { image: "atlas.png", mask: "mask.png" };
    const frames = { "front@1": { src: "prop1.png" }, "front@2": { src: "prop2.png" } };
    const sprites = { props: { first: { frames }, second: { frames } } };
    writeJson("public/iso/characters/characters.json", characters);
    writeJson("public/iso/props/sprites.json", sprites);
    write("public/iso/characters/atlas.png", Buffer.alloc(11));
    write("public/iso/characters/mask.png", Buffer.alloc(7));
    write("public/iso/props/prop1.png", Buffer.alloc(29));
    write("public/iso/props/prop2.png", Buffer.alloc(83));

    const script = fileURLToPath(new URL("../../measure-pixel-view-budget.mjs", import.meta.url));
    const result = execFileSync(process.execPath, [script, "iso", "flat", "public"], { cwd: root, encoding: "utf8" });
    expect(JSON.parse(result)).toEqual({
      dashboardJsGzip: { iso: isoBytes, flat: flatBytes, added: isoBytes - flatBytes },
      spritePng: { sharedCharacterAtlas: 18, propsDpr1: 29, propsDpr2: 83, dpr1: 47, dpr2: 101, bothScales: 130 },
      manifestsUncompressed: Buffer.byteLength(JSON.stringify(characters)) + Buffer.byteLength(JSON.stringify(sprites)),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
