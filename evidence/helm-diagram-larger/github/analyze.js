// Runs inside a page or frame that holds one Mermaid flowchart <svg>.
// Returns boxes, lines, texts and every place where a line runs through a box, a title or another line's label.
(() => {
  const root = document.querySelector("svg[id]") || document.querySelector("svg");
  if (!root) return { error: "no svg" };
  const rect = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  const text = (n) => (n.textContent || "").replace(/\s+/g, " ").trim();
  const boxes = [...root.querySelectorAll("g.node")].map((n) => ({ id: "box:" + text(n), r: rect(n) }));
  const titles = [...root.querySelectorAll("g.cluster-label, g.cluster .cluster-label")].map((n) => ({ id: "title:" + text(n), r: rect(n) }));
  const labels = [...root.querySelectorAll("g.edgeLabel")].filter((n) => text(n)).map((n) => ({ id: "label:" + text(n), r: rect(n) }));
  let paths = [...root.querySelectorAll("g.edgePaths path")];
  if (!paths.length) paths = [...root.querySelectorAll("path.flowchart-link")];
  const hits = [];
  const sampled = paths.map((p, i) => {
    const len = p.getTotalLength();
    const m = p.getScreenCTM();
    const pts = [];
    for (let d = 0; d <= len; d += 1.5) {
      const q = p.getPointAtLength(d);
      pts.push({ x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f, d, len });
    }
    const dashed = /edge-pattern-dotted/.test(p.getAttribute("class") || "");
    // GitHub's Mermaid writes the dots into the dash array. A dashed line that hops over another line loses them.
    const parts = getComputedStyle(p).strokeDasharray.split(",").length;
    return { name: p.id || p.getAttribute("data-id") || "line" + i, pts, dashed, drawnSolid: dashed && parts <= 4, hops: ((p.getAttribute("d") || "").match(/[Aa]/g) || []).length };
  });
  const inside = (pt, r, pad) => pt.x > r.left + pad && pt.x < r.right - pad && pt.y > r.top + pad && pt.y < r.bottom - pad;
  for (const line of sampled) {
    const seen = new Set();
    for (const pt of line.pts) {
      // A line touches the two boxes it connects at its ends.
      const atEnd = pt.d < 8 || pt.d > pt.len - 8;
      for (const b of [...boxes, ...titles, ...labels]) {
        if (b.id.startsWith("box:") && atEnd) continue;
        if (inside(pt, b.r, 1) && !seen.has(b.id)) { seen.add(b.id); hits.push({ line: line.name, through: b.id }); }
      }
    }
  }
  // Texts that are cut off or empty.
  const clipped = [];
  for (const n of root.querySelectorAll("foreignObject")) {
    const inner = n.firstElementChild;
    if (!inner) continue;
    const a = n.getBoundingClientRect(), b = inner.getBoundingClientRect();
    if (b.width > a.width + 1 || b.height > a.height + 1) clipped.push(text(n));
  }
  const svgRect = rect(root);
  return {
    boxes: boxes.map((b) => b.id.slice(4)),
    titles: titles.map((b) => b.id.slice(6)),
    labels: labels.map((b) => b.id.slice(6)),
    lines: sampled.map((l) => l.name + (l.dashed ? " (dashed)" : "")),
    hits, clipped,
    dashedDrawnSolid: sampled.filter((l) => l.drawnSolid).map((l) => l.name),
    hops: sampled.filter((l) => l.hops).map((l) => l.name), width: svgRect.right - svgRect.left, height: svgRect.bottom - svgRect.top,
    error: text(root).includes("Syntax error") ? "syntax error box" : null,
  };
})()
