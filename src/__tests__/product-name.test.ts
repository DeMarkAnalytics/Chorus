import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { locales } from "@/i18n/config";
import { PRODUCT_NAME_MARKER, withProductName } from "@/i18n/product-name";
import { BRAND_LINKS, PRODUCT_NAME } from "@/lib/brand";
import { docsUrlForLocale } from "@/components/resource-links";
import en from "../../messages/en.json";

const ROOT = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const FILES = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src"], { cwd: ROOT, encoding: "utf8" })
  .split("\n").filter((file) => /\.(?:tsx?|css)$/.test(file) && !file.startsWith("src/generated/"));
const isTest = (file: string) => /\/__(?:tests|mocks|test-utils)__\//.test(file);

const FORMER_NAME = "Chorus";
/** The hints on the GitHub and Docs buttons, which open the pages of the project we come from. */
const FORMER_NAME_MESSAGES = ["resourceLinks.githubAria", "resourceLinks.docsAria"];
/** Names that work today: headers, trailers, and an issue of the project we come from. */
const FORMER_NAME_IN_USE = /X-Chorus-[\w-]+|Chorus-Task|https:\/\/github\.com\/Chorus-AIDLC\/Chorus\/issues\/\d+/g;
/** Descriptions of agent tools change together with the names of the tools. */
const TOOLS = "src/mcp/tools/";

const escaped = PRODUCT_NAME.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The name of today: as it is written, also inside a longer word, and as a word of its own in any other case. */
const hasName = (text: string) => text.includes(PRODUCT_NAME) || new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(text);
const hasFormerName = (text: string) => /\bchorus\b/i.test(text) && new RegExp(`\\b${FORMER_NAME}\\b`).test(text.replace(FORMER_NAME_IN_USE, ""));

/** The texts in a source file: strings, templates and JSX, without comments and names in the code. */
function texts(file: string, source: string): { line: number; text: string }[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; text: string }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node)) {
      found.push({ line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

const typedIn = (file: string, source: string) => [
  ...source.split("\n").flatMap((text, index) => (hasName(text) ? [`${file}:${index + 1}`] : [])),
  ...(isTest(file) || file.startsWith(TOOLS) || !source.includes(FORMER_NAME) || file.endsWith(".css")
    ? []
    : texts(file, source).filter(({ text }) => hasFormerName(text)).map(({ line }) => `${file}:${line}`)),
];

type Messages = { [key: string]: string | Messages };
const flat = (messages: Messages, prefix = ""): [string, string][] => Object.entries(messages).flatMap(([key, value]) =>
  typeof value === "string" ? [[prefix + key, value] as [string, string]] : flat(value, `${prefix}${key}.`));

describe("the product name comes from public/brand/identity.json", () => {
  it("is typed in nowhere in src/; use PRODUCT_NAME from @/lib/brand", () => {
    expect(FILES.length).toBeGreaterThan(1000);
    expect(FILES.flatMap((file) => typedIn(file, read(file)))).toEqual([]);
    expect(FILES.filter(hasName)).toEqual([]);
  });

  it.each(locales)(`is typed in nowhere in messages/%s.json; write ${PRODUCT_NAME_MARKER}`, (locale) => {
    const messages = flat(JSON.parse(read(`messages/${locale}.json`)));
    expect(messages.filter(([, text]) => hasName(text))).toEqual([]);
    expect(messages.filter(([, text]) => hasFormerName(text)).map(([key]) => key)).toEqual(FORMER_NAME_MESSAGES);
  });

  it("is found in every kind of text, and not in a comment, a command or a name in the code", () => {
    const wrong = [
      `const a = "Open ${FORMER_NAME}";`,
      "const b = `${a} | " + FORMER_NAME + "`;",
      `const c = <p>Welcome to ${FORMER_NAME}</p>;`,
      `const d = <img alt="${FORMER_NAME}" />;`,
      `const e = "${PRODUCT_NAME}";`,
      `// ${PRODUCT_NAME}`,
    ];
    expect(typedIn("src/a.tsx", wrong.join("\n")).sort()).toEqual(wrong.map((_, index) => `src/a.tsx:${index + 1}`));
    const right = [
      `// ${FORMER_NAME} runs without Redis.`,
      `import { ${FORMER_NAME}Link } from "@/components/chorus-link";`,
      'const a = "chorus agents add"; const b = process.env.CHORUS_URL; const c = "chorus_checkin()";',
      `const d = "X-${FORMER_NAME}-Project";`,
    ];
    expect(typedIn("src/a.tsx", right.join("\n"))).toEqual([]);
  });

  it("is put into the messages by everyone who loads them", () => {
    const loaders = FILES.filter((file) => !isTest(file) && /(?<!import type [^\n]*)["'`][./]+\/messages\//.test(read(file)));
    expect(loaders.sort()).toEqual(["src/contexts/locale-context.tsx", "src/i18n/request.ts", "src/services/review-status.service.ts"]);
    for (const file of loaders) expect(read(file), file).toContain("withProductName(");
  });

  it("has no character that the message format reads", () => {
    expect(PRODUCT_NAME.trim()).toBe(PRODUCT_NAME);
    expect(PRODUCT_NAME).toMatch(/^[^{}<>'#%]+$/);
  });
});

describe("withProductName", () => {
  it.each(locales)("leaves no marker in %s", (locale) => {
    const file = JSON.parse(read(`messages/${locale}.json`));
    const named = flat(withProductName(file));
    expect(named.filter(([, text]) => text.includes(PRODUCT_NAME_MARKER))).toEqual([]);
    expect(named.filter(([, text]) => text.includes(PRODUCT_NAME)).length).toBeGreaterThan(60);
    expect(named.map(([key]) => key)).toEqual(flat(file).map(([key]) => key));
  });

  it("keeps the loaded file as it is and works through it once", () => {
    const before = JSON.stringify(en);
    expect(withProductName(en)).toBe(withProductName(en));
    expect(withProductName(en).common.appName).toBe(PRODUCT_NAME);
    expect(JSON.stringify(en)).toBe(before);
  });
});

describe("the links that people see", () => {
  it("are web addresses", () => {
    expect(Object.keys(BRAND_LINKS)).toEqual(["repository", "docs", "sourceCode"]);
    for (const link of Object.values(BRAND_LINKS)) expect(new URL(link).protocol).toBe("https:");
  });

  it("lead to the docs in the reader's language", () => {
    expect(locales.map(docsUrlForLocale)).toEqual([BRAND_LINKS.docs, ...["zh", "ko", "ja"].map((locale) => `${BRAND_LINKS.docs}/${locale}`)]);
  });
});
