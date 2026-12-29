import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SLACK_FIELDS } from "@/services/external-comms/providers/slack/settings";
import { listGitHosts } from "@/services/git-hosts/registry";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const settings = [
  "DESIGN_CREDENTIALS_KEY", "DESIGN_PLUGIN_OPENPENCIL_ENABLED", "DESIGN_PLUGIN_OPENPENCIL_BASE_URL",
  "OPENPENCIL_RENDER_CONCURRENCY", "OPENPENCIL_RENDER_STORAGE_ORIGINS", "NODE_EXTRA_CA_CERTS",
];

const gitHostSettings = ["GIT_HOST_COMPANY_UUID", ...listGitHosts().map(({ tokenEnvVar }) => tokenEnvVar)];
const documentedSlackSettings = [...read(".env.example").matchAll(/^# ((?:EXTERNAL_COMMS|SLACK)_[A-Z0-9_]+)=/gm)].map(([, name]) => name);
const passedOn = [...settings, "CHORUS_SECRETS_KEY", ...gitHostSettings, ...documentedSlackSettings, "PENDING_DIGEST_HOUR"];
const composeFiles = ["docker-compose.yml", "docker-compose.local.yml", "deploy/self-host/compose.yml"];
const entriesOf = (file: string, name: string) => read(file).split("\n").map((line) => line.trim())
  .filter((line) => line === `- ${name}` || line.startsWith(`- ${name}=`) || line.startsWith(`${name}:`));

describe("Optional settings in the Compose files", () => {
  // The image sets the renderer path, and the fake provider is for development only.
  it("covers every design setting that .env.example documents, except two", () => {
    const section = read(".env.example").split("# Design plugins:")[1].split("\n\n")[0];
    const documented = [...section.matchAll(/^# ([A-Z_]+)=/gm)].map(([, name]) => name);
    expect(documented.sort()).toEqual([...settings, "DESIGN_PLUGIN_FAKE", "OPENPENCIL_RENDER_PATH"].sort());
  });

  it("covers every Git host setting that .env.example documents", () => {
    expect([...read(".env.example").matchAll(/^# (GIT_HOST_[A-Z_]+)=/gm)].map(([, name]) => name)).toEqual(gitHostSettings);
  });

  it("finds every Slack setting that the code reads in .env.example", () => {
    const folder = "src/services/external-comms";
    const code = readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.includes("__tests__")).map((file) => read(path.join(folder, file))).join("\n");
    const named = [...code.matchAll(/(?:["'`]|process\.env\.)((?:EXTERNAL_COMMS|SLACK)_[A-Z0-9_]+)\b/g)].map(([, name]) => name);
    const fields = SLACK_FIELDS.flatMap(({ envVar }) => envVar ?? []);
    expect([...new Set([...fields, ...named])].sort()).toEqual([...documentedSlackSettings].sort());
  });

  // An empty string is a restriction for two of these, so an unset one must stay unset in the container.
  it.each(composeFiles)("%s passes each one on only when it is set", (file) => {
    for (const name of passedOn) {
      expect(entriesOf(file, name), name).toEqual([file.startsWith("deploy/") ? `${name}:` : `- ${name}`]);
    }
  });

  // The self-host files keep a default address: see self-host-compose.test.ts.
  it.each(["docker-compose.yml", "docker-compose.local.yml"])("%s passes the address on only when it is set", (file) => {
    expect(entriesOf(file, "NEXTAUTH_URL")).toEqual(["- NEXTAUTH_URL"]);
  });

  it.each([".env.example", "deploy/self-host/.env.example"])("%s names the Slack settings, the address and the hour", (file) => {
    for (const name of [...documentedSlackSettings, "NEXTAUTH_URL", "PENDING_DIGEST_HOUR"]) {
      expect(read(file), name).toMatch(new RegExp(`^(?:# )?${name}=`, "m"));
    }
  });

  it.each(["CONNECT_SLACK.md", "CONNECT_OPENPENCIL.md"])("docs/%s clears the same names in its commands", (guide) => {
    const unset = [...read(`docs/${guide}`).matchAll(/^ +unset (.+)$/gm)].flatMap(([, names]) => names.split(" "));
    expect(unset).toEqual(expect.arrayContaining([...documentedSlackSettings, "NEXTAUTH_URL", "PENDING_DIGEST_HOUR"]));
  });

  it.each(["install-local.sh", "deploy-local.sh"])("%s ignores values exported in the shell", (script) => {
    const body = read(`deploy/self-host/${script}`).split("compose() (")[1].split("docker compose")[0];
    const unset = body.split("\n").filter((line) => line.trim().startsWith("unset ")).flatMap((line) => line.trim().split(" ").slice(1));
    expect(unset).toEqual(expect.arrayContaining([...passedOn, "NEXTAUTH_URL"]));
  });
});
