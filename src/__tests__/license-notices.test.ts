import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const NOTICES = ["LICENSE.txt", "NOTICE.md", "THIRD_PARTY_NOTICES.md"];
const PACKAGES = [".", "packages/chorus-dsh", "packages/chorus-pi"];
const CHORUS = "](https://github.com/Chorus-AIDLC/Chorus)";
const text = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("license and notices", () => {
  it("NOTICE.md names Chorus, the date of the first change, the last commit taken and the license", () => {
    const notice = text("NOTICE.md");
    expect(notice).toContain(CHORUS);
    expect(notice).toMatch(/\*\*Changed since:\*\* \d{1,2} [A-Z][a-z]+ \d{4}\./);
    expect(notice).toMatch(/\*\*Last taken from Chorus:\*\* v\d+\.\d+\.\d+, commit `[0-9a-f]{40}`/);
    expect(notice).toContain("](LICENSE.txt)");
  });

  it.each([
    ["README.md", "License"],
    ["README.zh.md", "License"],
    ["README.ja.md", "ライセンス"],
    ["README.ko.md", "라이선스"],
  ])("%s links to Chorus, the license and the notice in its License section", (file, heading) => {
    const section = text(file).split(/^## /m).find((part) => part.startsWith(`${heading}\n`));
    for (const link of [CHORUS, "](LICENSE.txt)", "](NOTICE.md)"]) expect(section).toContain(link);
  });

  it.each(PACKAGES)("the npm package in %s contains all three files", async (directory) => {
    // Without --ignore-scripts, the main package starts a full build.
    const { stdout } = await promisify(execFile)("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: join(ROOT, directory),
      maxBuffer: 64 * 1024 * 1024,
      timeout: 170_000,
      shell: process.platform === "win32",
    });
    const [{ files }] = JSON.parse(stdout) as [{ files: { path: string }[] }];
    expect(files.map(({ path }) => path)).toEqual(expect.arrayContaining(NOTICES));
  }, 180_000);

  it.each(PACKAGES)("a release requires all three files in the npm package in %s", (directory) => {
    const { packages } = JSON.parse(text("scripts/coordinated-npm-release/manifest.json")) as {
      packages: { directory: string; requiredFiles: string[] }[];
    };
    const entry = packages.find((candidate) => candidate.directory === directory);
    expect(entry?.requiredFiles).toEqual(expect.arrayContaining(NOTICES));
  });

  it.each(["packages/chorus-dsh", "packages/chorus-pi"])("the copies in %s equal the originals", (directory) => {
    for (const file of NOTICES) {
      expect(readFileSync(join(ROOT, directory, file)).equals(readFileSync(join(ROOT, file))), file).toBe(true);
    }
  });
});
