import { as, done, log, login, rest, save, state, step } from "./lib.mjs";
await login();
state.agents = {}; state.keys = {};
for (const [name, roles] of [["Author", ["admin_agent"]], ["Coordinator", ["admin_agent"]], ["Quinn", ["developer_agent"]]]) {
  const a = await rest("POST", "/api/agents", { name, roles });
  state.agents[name] = a.uuid; state.keys[name] = (await rest("POST", "/api/api-keys", { agentUuid: a.uuid, name: "test" })).key;
}
state.projects = {};
for (const [k, name] of [["A", "Without a reviewer"], ["B", "With a reviewer"]]) state.projects[k] = (await rest("POST", "/api/projects", { name })).uuid;
const m = (role, n) => ({ role, agentUuid: state.agents[n] });
const team = await rest("POST", "/api/agent-teams", { name: "Demo team", members: [m("lead", "Coordinator"), m("product", "Author"), m("development", "Author"), m("review", "Quinn")] });
state.team = (team.team ?? team).uuid;
await rest("PUT", `/api/projects/${state.projects.B}/team`, { templateUuid: state.team, overrides: {} });
save(); log("setup", { agents: state.agents, projects: state.projects, team: state.team }); await done();
