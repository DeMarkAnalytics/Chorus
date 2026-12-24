import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const settings = [
  "DESIGN_CREDENTIALS_KEY", "DESIGN_PLUGIN_OPENPENCIL_ENABLED", "DESIGN_PLUGIN_OPENPENCIL_BASE_URL",
  "OPENPENCIL_RENDER_CONCURRENCY", "OPENPENCIL_RENDER_STORAGE_ORIGINS", "NODE_EXTRA_CA_CERTS",
];

describe("OpenPencil settings in the Compose files", () => {
  it("covers every OpenPencil setting that .env.example documents, except the path the image sets", () => {
    const documented = [...read(".env.example").matchAll(/^# (\w*OPENPENCIL\w*)=/gm)].map(([, name]) => name);
    expect(documented).toContain("OPENPENCIL_RENDER_PATH");
    expect(settings).toEqual(expect.arrayContaining(documented.filter((name) => name !== "OPENPENCIL_RENDER_PATH")));
  });

  // An empty string is a restriction for two of these, so an unset one must stay unset in the container.
  it.each(["docker-compose.yml", "docker-compose.local.yml", "deploy/self-host/compose.yml"])("%s passes each one on only when it is set", (file) => {
    const lines = read(file).split("\n").map((line) => line.trim());
    for (const name of settings) {
      const entries = lines.filter((line) => line.startsWith(`- ${name}`) || line.startsWith(`${name}:`));
      expect(entries).toEqual([file.startsWith("deploy/") ? `${name}:` : `- ${name}`]);
    }
  });

  it.each(["install-local.sh", "deploy-local.sh"])("%s ignores values exported in the shell", (script) => {
    const body = read(`deploy/self-host/${script}`).split("compose() (")[1].split("docker compose")[0];
    const unset = body.split("\n").filter((line) => line.trim().startsWith("unset ")).flatMap((line) => line.trim().split(" ").slice(1));
    expect(unset).toEqual(expect.arrayContaining(settings));
  });
});
