// Compares two records of mdiff.mjs: usage: node mdiff-compare.mjs <base.json> <head.json>
import { readFileSync } from "node:fs";
const [, , fa, fb] = process.argv;
const a = JSON.parse(readFileSync(fa)), b = JSON.parse(readFileSync(fb));
console.log(`base ${a.base} against head ${b.base}, window ${a.size}`);
for (const state of Object.keys(a.cursor)) {
  const A = a.cursor[state], B = b.cursor[state];
  if (!B) { console.log(`cursor ${state}: missing in head`); continue; }
  const kinds = {};
  let same = 0;
  const n = Math.min(A.map.length, B.map.length);
  for (let i = 0; i < n; i++) {
    const [x, y, u] = A.map[i], [x2, y2, v] = B.map[i];
    if (x !== x2 || y !== y2) { kinds["grid differs"] = (kinds["grid differs"] || 0) + 1; continue; }
    if (u === v) { same++; continue; }
    const key = `${u} -> ${v}`;
    (kinds[key] ??= []).push([x, y]);
  }
  console.log(`cursor ${state}: ${same} of ${n} points the same (${A.map.length} and ${B.map.length} points)`);
  for (const [k, list] of Object.entries(kinds)) {
    if (typeof list === "number") { console.log(`  ${k}: ${list}`); continue; }
    const xs = list.map((p) => p[0]), ys = list.map((p) => p[1]);
    console.log(`  ${k}: ${list.length} points, x ${Math.min(...xs)}..${Math.max(...xs)}, y ${Math.min(...ys)}..${Math.max(...ys)}`);
  }
}
for (const state of Object.keys(a.press)) {
  const A = a.press[state], B = b.press[state];
  if (!B) { console.log(`press ${state}: missing in head`); continue; }
  console.log(`press ${state}: places base [${A.kinds.join(" ")}] head [${B.kinds.join(" ")}]`);
  let same = 0, n = 0;
  for (const key of new Set([...Object.keys(A.trials), ...Object.keys(B.trials)])) {
    n++;
    const u = A.trials[key], v = B.trials[key];
    if (!u || !v) { console.log(`  ${key}: only in ${u ? "base" : "head"}: ${JSON.stringify(u ?? v)}`); continue; }
    if (u.selected === v.selected && u.moved === v.moved && u.zoomed === v.zoomed) { same++; if (u.clicks !== v.clicks) console.log(`  ${key}: same result, click target ${u.clicks || "-"} -> ${v.clicks || "-"}`); continue; }
    console.log(`  ${key}: DIFFERENT base ${JSON.stringify(u)} head ${JSON.stringify(v)}`);
  }
  console.log(`  ${same} of ${n} pairs with the same result`);
}
