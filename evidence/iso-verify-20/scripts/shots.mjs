// Static screenshots of the 20-agent scene and the bytes the scene loaded.
// usage: node shots.mjs <light|dark> <dpr>
import { launch, openWorkspace, watchConsole, caption, touch, setStates, BASELINE } from "./lib.mjs";
import { writeFileSync } from "node:fs";

const [, , theme = "light", dprArg = "2"] = process.argv;
const dpr = Number(dprArg);
setStates(BASELINE);
touch();
const { browser, ctx } = await launch({ dpr, theme });
const page = await ctx.newPage();
const log = watchConsole(page);

// Bytes on the wire and decoded, per response under /iso/.
const cdp = await ctx.newCDPSession(page);
await cdp.send("Network.enable");
await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
const reqs = new Map();
cdp.on("Network.responseReceived", (e) => { if (e.response.url.includes("/iso/")) reqs.set(e.requestId, { url: e.response.url, status: e.response.status, encoding: e.response.headers["content-encoding"] ?? e.response.headers["Content-Encoding"] ?? "" }); });
cdp.on("Network.dataReceived", (e) => { const r = reqs.get(e.requestId); if (r) r.decoded = (r.decoded ?? 0) + e.dataLength; });
cdp.on("Network.loadingFinished", (e) => { const r = reqs.get(e.requestId); if (r) r.wire = e.encodedDataLength; });

const { dialog, canvas } = await openWorkspace(page);
await page.waitForTimeout(7000);
const tag = `${theme}-${dpr}x`;
await dialog.screenshot({ path: `out/scene-${tag}-dialog.png` });
await canvas.screenshot({ path: `out/scene-${tag}.png` });
// A second frame 400 ms on, to show the poses animate.
await page.waitForTimeout(400);
await canvas.screenshot({ path: `out/scene-${tag}-b.png` });

const rows = [...reqs.values()];
const sum = (list, k) => list.reduce((n, r) => n + (r[k] ?? 0), 0);
const chars = rows.filter((r) => r.url.includes("/iso/characters/"));
const props = rows.filter((r) => r.url.includes("/iso/props/"));
const bytes = {
  characters: { files: chars.length, decoded: sum(chars, "decoded"), wire: sum(chars, "wire"), list: chars.map((r) => ({ file: r.url.split("/iso/")[1], status: r.status, decoded: r.decoded, wire: r.wire, encoding: r.encoding })) },
  props: {
    files: props.length, decoded: sum(props, "decoded"), wire: sum(props, "wire"),
    at1x: { files: props.filter((r) => r.url.includes("@1x")).length, decoded: sum(props.filter((r) => r.url.includes("@1x")), "decoded") },
    at2x: { files: props.filter((r) => r.url.includes("@2x")).length, decoded: sum(props.filter((r) => r.url.includes("@2x")), "decoded") },
    manifest: sum(props.filter((r) => r.url.endsWith(".json")), "decoded"),
  },
  total: { files: rows.length, decoded: sum(rows, "decoded"), wire: sum(rows, "wire") },
};
const result = { theme, dpr, caption: await caption(dialog), isDark: await page.evaluate(() => document.documentElement.classList.contains("dark")), canvas: await canvas.boundingBox(), bytes, console: log };
writeFileSync(`out/shots-${tag}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, bytes: { characters: { ...bytes.characters }, props: { ...bytes.props }, total: bytes.total } }, null, 1));
await browser.close();
