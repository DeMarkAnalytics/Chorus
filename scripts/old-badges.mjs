import { createRequire } from "node:module"; import { W } from "./lib.mjs";
const { chromium } = createRequire("<folder with playwright-core>/")("playwright-core");
const B = "http://localhost:8694", u = (k, n) => `${k}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`, p = u("b", 1);
const l = await fetch(`${B}/api/auth/default-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "demo@example.com", password: "demo-pass-1" }) });
const cookie = l.headers.getSetCookie()[0].split(";")[0]; console.log("login", l.status, (await l.json()).data.user.uuid);
for (const [t, id] of [["proposal", u("9", 1)], ["proposal", u("9", 2)], ...[1, 2, 3, 4, 5, 6].map((n) => ["task", u("7", n)]), ["idea", u("d", 1)], ["idea", u("d", 2)]]) {
  const r = await (await fetch(`${B}/api/comments?targetType=${t}&targetUuid=${id}&pageSize=50`, { headers: { cookie } })).json(); const c = r.data?.comments ?? r.data ?? [];
  console.log(t, id.slice(-1), Array.isArray(c) ? c.map((x) => `${x.uuid.slice(-2)} ${x.author?.name}: ${x.review ? `${x.review.verdict}/${x.review.relation}/${x.review.shownAsReviewer ? "Reviewer" : "own name"}` : "none"}`).join(" | ") : JSON.stringify(r).slice(0, 200)); }
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] }); const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } });
await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: B }]);
await Promise.all([1, 2, 4, 5].map(async (n) => { const g = await ctx.newPage(); g.setDefaultTimeout(9000); await g.goto(`${B}/projects/${p}/tasks?panel=${u("7", n)}`); await g.getByRole("tab", { name: /^Activity/ }).or(g.getByRole("button", { name: /^Activity/ })).last().click().catch(() => {}); await g.waitForTimeout(2500); console.log(`T${n} badges:`, await g.getByTestId("review-badge").allInnerTexts()); await g.screenshot({ path: `${W}/shots/old-T${n}.png` }); }));
await b.close();
