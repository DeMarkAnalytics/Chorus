import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listGitHosts } from "@/services/git-hosts/registry";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const settings = [
  "DESIGN_CREDENTIALS_KEY", "DESIGN_PLUGIN_OPENPENCIL_ENABLED", "DESIGN_PLUGIN_OPENPENCIL_BASE_URL",
  "OPENPENCIL_RENDER_CONCURRENCY", "OPENPENCIL_RENDER_STORAGE_ORIGINS", "NODE_EXTRA_CA_CERTS",
];

const gitHostSettings = ["GIT_HOST_COMPANY_UUID", ...listGitHosts().map(({ tokenEnvVar }) => tokenEnvVar)];
const passedOn = [...settings, "CHORUS_SECRETS_KEY", ...gitHostSettings];

describe("OpenPencil, integration and Git host settings in the Compose files", () => {
  // The image sets the renderer path, and the fake provider is for development only.
  it("covers every design setting that .env.example documents, except two", () => {
    const section = read(".env.example").split("# Design plugins:")[1].split("\n\n")[0];
    const documented = [...section.matchAll(/^# ([A-Z_]+)=/gm)].map(([, name]) => name);
    expect(documented.sort()).toEqual([...settings, "DESIGN_PLUGIN_FAKE", "OPENPENCIL_RENDER_PATH"].sort());
  });

  it("covers every Git host setting that .env.example documents", () => {
    expect([...read(".env.example").matchAll(/^# (GIT_HOST_[A-Z_]+)=/gm)].map(([, name]) => name)).toEqual(gitHostSettings);
  });

  // An empty string is a restriction for two of these, so an unset one must stay unset in the container.
  it.each(["docker-compose.yml", "docker-compose.local.yml", "deploy/self-host/compose.yml"])("%s passes each one on only when it is set", (file) => {
    const lines = read(file).split("\n").map((line) => line.trim());
    for (const name of passedOn) {
      const entries = lines.filter((line) => line.startsWith(`- ${name}`) || line.startsWith(`${name}:`));
      expect(entries).toEqual([file.startsWith("deploy/") ? `${name}:` : `- ${name}`]);
    }
  });

  it.each(["install-local.sh", "deploy-local.sh"])("%s ignores values exported in the shell", (script) => {
    const body = read(`deploy/self-host/${script}`).split("compose() (")[1].split("docker compose")[0];
    const unset = body.split("\n").filter((line) => line.trim().startsWith("unset ")).flatMap((line) => line.trim().split(" ").slice(1));
    expect(unset).toEqual(expect.arrayContaining(passedOn));
  });
});
