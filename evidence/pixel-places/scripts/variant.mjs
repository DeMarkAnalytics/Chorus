// A second roster with seven agents at the whiteboards, so a board has watchers. usage: node variant.mjs
import { launch, openWorkspace, sql, touch } from "./lib.mjs";
sql(`UPDATE "AgentSession" s SET "reportedActivity"='planning', "reportedWaitingOn"=NULL FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name IN ('Homer','Mario','Bender','Juno','Nova','Echo');`);
touch();
const { browser, ctx } = await launch({ dpr: 2, theme: "light", viewport: { width: 1600, height: 1000 } });
const page = await ctx.newPage();
const { dialog, canvas } = await openWorkspace(page);
await dialog.getByRole("button", { name: "Full size" }).click();
await dialog.getByRole("button", { name: "Normal size" }).waitFor();
await page.waitForLoadState("networkidle");
await page.waitForTimeout(4000);
await canvas.screenshot({ path: "out/app-light-2x-full-boards-canvas.png" });
await browser.close();
// Back to the first roster.
sql(`UPDATE "AgentSession" s SET "reportedActivity"='working' FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name IN ('Homer','Mario','Bender');
     UPDATE "AgentSession" s SET "reportedActivity"='waiting', "reportedWaitingOn"='machine' FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name = 'Juno';
     UPDATE "AgentSession" s SET "reportedActivity"='waiting', "reportedWaitingOn"='human' FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name = 'Nova';
     UPDATE "AgentSession" s SET "reportedActivity"='researching' FROM "Agent" a WHERE a.uuid=s."agentUuid" AND a.name = 'Echo';`);
