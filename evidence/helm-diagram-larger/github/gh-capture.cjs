// Capture the Mermaid diagrams of a Markdown page on GitHub in the light and the dark theme.
// node gh-capture.cjs <url> <out-dir> <prefix>
// Writes <prefix>-<n>-light.png / -dark.png per diagram and prints the crossing check for each.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright-core");

const analyze = fs.readFileSync(path.join(__dirname, "analyze.js"), "utf8");

(async () => {
  const [url, outDir, prefix] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });
  let failed = false;
  for (const scheme of ["light", "dark"]) {
    const context = await browser.newContext({
      colorScheme: scheme,
      viewport: { width: 1280, height: 1600 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForSelector("iframe[src*='mermaid']", { timeout: 60000, state: "attached" });
    const mode = await page.evaluate(() => ({
      mode: document.documentElement.getAttribute("data-color-mode"),
      background: getComputedStyle(document.body).backgroundColor,
    }));
    // GitHub re-renders the page after load, so wait and look the frames up again each time.
    await page.waitForLoadState("networkidle", { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const list = page.locator("iframe[src*='mermaid']");
    const count = await list.count();
    console.log(`${scheme}: ${count} diagrams, page background ${mode.background}`);
    for (let i = 0; i < count; i++) {
      const el = list.nth(i);
      await el.scrollIntoViewIfNeeded();
      await page.waitForTimeout(1500);
      const frame = await (await el.elementHandle()).contentFrame();
      await frame.waitForSelector("svg", { timeout: 60000 });
      await page.waitForTimeout(1500);
      const report = await frame.evaluate(analyze);
      const info = await frame.evaluate(() => {
        const svg = document.querySelector("svg[id]") || document.querySelector("svg");
        const firstBox = svg.querySelector("g.node rect, g.node path");
        const firstText = svg.querySelector("g.node span, g.node p, g.node text");
        return {
          body: getComputedStyle(document.body).backgroundColor,
          box: firstBox ? getComputedStyle(firstBox).fill : null,
          text: firstText ? getComputedStyle(firstText).color : null,
          role: svg.getAttribute("aria-roledescription"),
        };
      });
      const file = path.join(outDir, `${prefix}-${i + 1}-${scheme}.png`);
      // The frame grows to the height of its drawing; capture the whole frame element.
      await el.screenshot({ path: file });
      const real = report.hits.filter((h) => !h.through.startsWith("label:"));
      const onLabel = report.hits.filter((h) => h.through.startsWith("label:"));
      const show = (list) => list.map((h) => `${h.line} through ${h.through}`).join("; ") || "none";
      if (report.error || real.length || report.clipped.length || report.dashedDrawnSolid.length) failed = true;
      console.log(
        `  diagram ${i + 1} (${info.role}): ${report.boxes.length} boxes, ${report.lines.length} line paths, ${Math.round(report.width)}x${Math.round(report.height)}\n` +
          `    box fill ${info.box}, text ${info.text}\n` +
          `    lines through boxes or titles: ${show(real)}\n` +
          `    lines over a label: ${show(onLabel)}\n` +
          `    cut-off texts: ${report.clipped.join(", ") || "none"}${report.error ? "\n    ERROR " + report.error : ""}\n` +
          `    dashed lines drawn solid: ${report.dashedDrawnSolid.join(", ") || "none"}\n` +
          `    lines that hop over a line: ${report.hops.join(", ") || "none"}\n` +
          `    boxes: ${report.boxes.join(" | ")}\n` +
          `    titles: ${report.titles.join(" | ")}\n` +
          `    labels: ${report.labels.join(" | ")}\n` +
          `    -> ${file}`,
      );
    }
    await context.close();
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
