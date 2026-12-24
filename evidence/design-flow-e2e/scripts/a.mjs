import { q, S, save, rest, ok, mcp, login, browserFor, log, base, D, db } from "./lib.mjs";
const bill = await login("bill"), pm = await mcp(S.agents.pm.key), de = await mcp(S.agents.designer.key);
const mk = async (n) => { const p = ok(await rest(bill, "POST", "/api/projects", { name: n, description: "e2e" })); return p.uuid ?? p.project.uuid; };
S.on = await mk("Storefront"); S.off = await mk("Docs site"); save();
for (const p of [S.on, S.off]) for (const [u, role] of [["erin", "editor"], ["vic", "viewer"]]) log("member", u, (await rest(bill, "POST", `/api/projects/${p}/members`, { userUuid: S.people[u], role })).status);
// setting, in the browser
const { browser, page } = await browserFor(bill);
await page.goto(`${base}/projects/${S.on}/dashboard?settings=agent-cwds`);
const sec = page.getByTestId("project-design-settings"); await sec.waitFor();
await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => /Save Changes/i.test(b.textContent) && !b.disabled));
await sec.getByRole("switch").click(); await sec.getByRole("combobox").click();
log("designer options", await page.getByRole("option").allInnerTexts());
await page.getByRole("option", { name: /Dee/ }).click(); await sec.scrollIntoViewIfNeeded();
await page.screenshot({ path: `${D}/shots/00-setting.png` });
await page.getByRole("button", { name: /Save Changes/i }).click(); await page.waitForTimeout(1500);
const gp = await pm.call("chorus_get_project", { projectUuid: S.on }); log("project", gp.json?.requireDesign, gp.json?.designerAgent);
log("agent changes setting:", (await rest({ key: S.agents.pm.key }, "PATCH", `/api/projects/${S.on}`, { requireDesign: false })).body);
const st = async (label) => { const r = await pm.call("chorus_get_idea", { ideaUuid: S.idea }); log(`  [idea @ ${label}]`, r.json?.status, r.json?.elaborationStatus, r.json?.derivedStatus, r.json?.badgeHint, "includesUi=" + r.json?.includesUi); };
// 1
const i = await pm.call("chorus_pm_create_idea", { projectUuid: S.on, title: "Checkout redesign", content: "Put cart, shipping and payment on one page." });
S.idea = i.json?.uuid; save(); log("1 create idea", i.err, i.text.slice(0, 200)); await st("created");
log("claim", (await pm.call("chorus_claim_idea", { ideaUuid: S.idea })).text.slice(0, 150));
const e = await pm.call("chorus_edit_idea", { ideaUuid: S.idea, includesUi: true }); log("1 mark", e.err, e.text.slice(0, 250)); await st("marked");
// 2
const r = await pm.call("chorus_pm_start_elaboration", { ideaUuid: S.idea, depth: "minimal", questions: [{ id: "q1", text: "Which direction?", category: "functional", options: [{ id: "a", label: "One page" }, { id: "b", label: "Three steps" }] }] });
log("2 round", r.err, r.text.slice(0, 300)); await st("round 1 open");
await page.goto(`${base}/projects/${S.on}/dashboard?panel=${S.idea}&tab=elaboration`); await page.waitForTimeout(3000);
await page.screenshot({ path: `${D}/shots/01-round1.png` });
log(await page.evaluate(() => [...document.querySelectorAll("button,[role=radio],[role=tab]")].map((b) => (b.getAttribute("role") || "b") + ":" + (b.innerText || b.getAttribute("aria-label") || "").replace(/\n/g, "/").slice(0, 40)).filter((x) => x.length > 3).join(" | ")));
await browser.close(); await db.end(); process.exit(0);
