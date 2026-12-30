import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import notDone from "./typed-in-colors.not-done.json";

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const FILES = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src"], { cwd: ROOT, encoding: "utf8" })
  .split("\n").filter((file) => /\.(?:tsx?|css)$/.test(file) && !file.startsWith("src/generated/") && !/\/__(?:tests|mocks|test-utils)__\//.test(file));

/** These keep colors of their own for good. */
const EXCEPTIONS: Record<string, string> = {
  "src/lib/iso/": "the drawings of Pixel View",
  "src/lib/agent-color.ts": "the agent colors of Pixel View",
  "src/lib/export/": "the print colors of exported files",
  "src/lib/streamdown-plugins.ts": "the colors of code come from the library",
  "src/services/design-plugins/providers/fake.ts": "test data",
};

const PALETTE = "slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const TYPED_IN = [
  // bg-blue-100, text-white, border-t-black
  new RegExp(`(?<![\\w-])[a-z]+(?:-[a-z]+)*-(?:(?:${PALETTE})-\\d{2,3}|white|black)(?![\\w-])`),
  // #fff, #E5E2DC. An issue such as "#559" stands behind a space and has only digits.
  /(?<![\w&/])(?!(?<=\s)#\d{3,4}\b)#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/i,
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]/i,
];
/** Black that only dims: the layer behind an open dialog, and a shadow in the style sheet. */
const DIMMED = /(?<![\w-])bg-black\/\d+(?![\w-])|box-shadow:[^;\n]*\brgba\(0, 0, 0, [\d.]+\)/g;
const isTypedIn = (text: string) => TYPED_IN.some((pattern) => pattern.test(text.replace(DIMMED, "")));

/** Lines with a typed-in color. Comments do not count, and neither do the values that pnpm brand:build writes. */
function typedIn(file: string, source: string): number[] {
  if (!isTypedIn(source)) return [];
  if (file.endsWith(".css")) {
    const blank = (text: string) => text.replace(/[^\n]/g, "");
    const own = source.replace(/\/\* brand:build (?:light|dark|classes):[\s\S]*?\/\* brand:build end \*\//g, blank).replace(/\/\*[\s\S]*?\*\//g, blank);
    return own.split("\n").flatMap((line, index) => (isTypedIn(line) ? [index + 1] : []));
  }
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = new Set<number>();
  const visit = (node: ts.Node) => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node)) && isTypedIn(node.text)) {
      lines.add(tree.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return [...lines];
}

describe("colors come from public/brand/colors.json", () => {
  const isException = (file: string) => Object.keys(EXCEPTIONS).some((start) => file.startsWith(start));
  const found = FILES.filter((file) => !isException(file)).map((file) => ({ file, lines: typedIn(file, read(file)) })).filter(({ lines }) => lines.length > 0);

  it("are typed in nowhere else; use a class name such as bg-success-surface (docs/BRAND.md)", () => {
    expect(FILES.length).toBeGreaterThan(700);
    expect(found.filter(({ file }) => !notDone.includes(file)).map(({ file, lines }) => `${file}:${lines.join(",")}`)).toEqual([]);
  });

  it("have a list of files that are not done, without the ones that are", () => {
    const names = found.map(({ file }) => file);
    expect(notDone.filter((file) => !names.includes(file)), "remove these from typed-in-colors.not-done.json").toEqual([]);
    expect(notDone).toEqual([...new Set(notDone)].sort());
  });

  it("have exceptions that still exist", () => {
    for (const start of Object.keys(EXCEPTIONS)) expect(FILES.some((file) => file.startsWith(start)), start).toBe(true);
  });

  it.each([
    "bg-blue-100", "dark:hover:bg-red-900/40", "text-white", "border-t-black", "bg-black", "from-emerald-500", "ring-offset-gray-50", "bg-[#E5E2DC]", "#fff", "#1D9E75",
    "1px solid #00000040", "rgba(0, 0, 0, 0.5)", "hsl(21 49% 55%)", "oklch(0.7 0.1 200)", "bg-[rgb(1,2,3)]", "bg-black/50 text-white",
  ])("%s is one", (color) => {
    expect(typedIn("src/a.tsx", `const a = <p className="p-2 ${color} mt-1" />;`)).toEqual([1]);
    expect(typedIn("src/a.ts", `const a = 1;\nconst b = \`${color} \${a}\`;`)).toEqual([2]);
    expect(typedIn("src/a.tsx", `// ${color}\nconst a = <p>{/* ${color} */}</p>;`)).toEqual([]);
  });

  it.each([
    "bg-success-surface", "text-icon-1-text", "border-border", "bg-primary/90", "bg-black/50", "var(--primary)", "color-mix(in srgb, var(--primary) 20%, transparent)",
    "fixed in #559", "/projects#notes", "issues/559#c1", "&#39;", "whitespace-nowrap", "text-[13px]", "z-100",
  ])("%s is none", (text) => {
    expect(typedIn("src/a.tsx", `const a = "${text}";`)).toEqual([]);
  });

  it("are found in the style sheet outside of the part that pnpm brand:build writes", () => {
    const css = "/* brand:build light: x */\n--card: #FFFFFF;\n/* brand:build end */\n/* #FFF */\n.a { color: #FFFFFF; }\n.b { box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08); }";
    expect(typedIn("src/a.css", css)).toEqual([5]);
  });
});
