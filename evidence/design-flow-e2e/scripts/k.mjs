import { q, S, rest, ok, login, browserFor, log, base, D, db, mcp } from "./lib.mjs"; import { pm, de, idea, prop, submit, pstat, waive } from "./common.mjs"; import * as ui from "./ui.mjs";
const bill = await login("bill"); const { browser, page } = await browserFor(bill); const ref = (p, shot) => ui.action(page, S.on, p, "Submit for Review", { shot, wait: 1200 });
const i1 = await idea("Export wizard 2"), p1 = await prop("Exports 2", [i1]); log("unmarked:", await ref(p1, "40-submit-unmarked"));
await rest(bill, "PATCH", `/api/ideas/${i1}`, { includesUi: true }); log("no design:", await ref(p1, "41-submit-no-design"));
const l = (await de.call("chorus_design_link", { providerId: "fake", urlOrId: "https://fake-design.example/frame/exports", proposalUuid: p1 })).json.link.uuid; log("not captured:", await ref(p1, "42-submit-not-captured"));
await de.call("chorus_design_snapshot", { linkUuid: l }); log("captured:", await ref(p1), await pstat(p1));
const i2 = await idea("Gone 2", true), p2 = await prop("Gone 2", [i2]); await rest(bill, "DELETE", `/api/ideas/${i2}`); log("deleted idea:", await ref(p2, "43-submit-deleted"));
log("MCP text unchanged:", await submit(p2));
const i3 = await idea("Off 2", undefined, S.off); const r = await pm.call("chorus_pm_create_proposal", { projectUuid: S.off, title: "Empty", inputType: "idea", inputUuids: [i3] }); const p3 = r.text.match(/"uuid": "([^"]+)/)[1]; log("setting off, empty proposal:", await ui.action(page, S.off, p3, "Submit for Review", { wait: 1200 }));
// Pending page: approve a proposal that lost its design after submission
await db.query('DELETE FROM "DesignLink" WHERE "proposalUuid"=$1', [p1]); await page.goto(`${base}/pending`); await page.waitForTimeout(2000);
await page.getByText("Exports 2").first().click().catch(() => {}); await page.waitForTimeout(1200); log("pending buttons:", (await page.getByRole("button", { name: /Approve/ }).allInnerTexts()).join("|"));
await page.getByRole("button", { name: /Approve/ }).first().click(); await page.waitForTimeout(800); const d = page.getByRole("dialog"); if (await d.count()) { log("dialog:", (await d.last().innerText()).slice(0, 160).replace(/\n/g, " | ")); await d.last().getByRole("button", { name: /Approve/ }).last().click(); } await page.waitForTimeout(1500); await page.screenshot({ path: `${D}/shots/44-pending-approve.png` });
log("after:", (await page.getByRole("alert").allInnerTexts()).join("|"), await pstat(p1));
// unlink while pending through the product, too
log("designer unlinks on a pending proposal:", (await de.call("chorus_design_unlink", { linkUuid: l })).text.slice(0, 160));
await browser.close(); await db.end(); process.exit(0);
