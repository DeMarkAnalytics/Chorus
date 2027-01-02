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
  .split("\n").filter((file) => /\.tsx?$/.test(file) && !file.startsWith("src/generated/"));
const isTest = (file: string) => /\/__(?:tests|mocks|test-utils)__\//.test(file);

/** Names that the product had. When you change the name, add the one you replace. */
const FORMER_NAMES = ["Chorus"];
/** The hints on the GitHub and Docs buttons, which open the pages of the project we come from. */
const FORMER_NAME_MESSAGES = ["resourceLinks.githubAria", "resourceLinks.docsAria"];
/** Names that work today: headers, the line that marks the commits of a task, and an issue of the project we come from. */
const FORMER_NAME_IN_USE = /X-Chorus-[\w-]+|Chorus-Task: |https:\/\/github\.com\/Chorus-AIDLC\/Chorus\/issues\/\d+/g;
/** Descriptions of agent tools change together with the names of the tools. */
const TOOLS = "src/mcp/tools/";

/** Only Latin letters continue a name: Korean and Japanese add particles to it without a space. */
const word = (...names: string[]) => new RegExp(`(?<![\\p{Script=Latin}\\p{N}])(?:${names.join("|")})(?![\\p{Script=Latin}\\p{N}])`, "u");
/** A name like "LineShaft" or "Line Shaft" is found in every spelling, also inside another word. */
const spellings = (name: string) => {
  const parts = name.split(/[ -]|(?<=\p{Ll})(?=\p{Lu})/u);
  return parts.length > 1 ? new RegExp(parts.join("[ _-]?"), "iu") : null;
};
/** A name like "Harbor" can also be an ordinary word, so it counts only as it is written. */
const SPELLINGS = spellings(PRODUCT_NAME);
const NAME = SPELLINGS ?? word(PRODUCT_NAME);
/** Without a former name there is nothing to look for. An empty pattern would find every text. */
const formerNames = (names: string[]) => (names.length > 0 ? word(...names) : null);
const OTHER_NAMES = FORMER_NAMES.filter((name) => name !== PRODUCT_NAME);
const FORMER_NAME = formerNames(OTHER_NAMES);
const hasName = (text: string) => NAME.test(text);
const hasFormerName = (text: string) => FORMER_NAME?.test(text.replace(FORMER_NAME_IN_USE, "")) ?? false;

/**
 * The texts in a source file: strings, templates, patterns and JSX, without comments and type imports.
 * Names in the code count too, unless the product name is an ordinary word.
 */
function texts(file: string, source: string): { line: number; text: string }[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; text: string }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node) || ts.isRegularExpressionLiteral(node) || (SPELLINGS && ts.isIdentifier(node) && SPELLINGS.test(node.text))) {
      found.push({ line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** Tests may mention a former name, for example in a title. The name of today would break them at the next change. */
function typedIn(file: string, source: string): string[] {
  const former = !isTest(file) && !file.startsWith(TOOLS);
  // In the source, "\nName" has a letter in front of the name, so this first look ignores the borders of words.
  // Parsing is slow under coverage, so a file where a former name is allowed is parsed only for the name of today.
  const names = former ? [PRODUCT_NAME, ...FORMER_NAMES] : [PRODUCT_NAME];
  if (!SPELLINGS?.test(source) && !names.some((name) => source.includes(name))) return [];
  return texts(file, source)
    .filter(({ text }) => hasName(text) || (former && hasFormerName(text)))
    .map(({ line }) => `${file}:${line}`);
}

type Messages = { [key: string]: string | Messages };
const flat = (messages: Messages, prefix = ""): [string, string][] => Object.entries(messages).flatMap(([key, value]) =>
  typeof value === "string" ? [[prefix + key, value] as [string, string]] : flat(value, `${prefix}${key}.`));

describe("the product name comes from public/brand/identity.json", () => {
  it("is typed in nowhere in src/; use PRODUCT_NAME from @/lib/brand", () => {
    expect(FILES.length).toBeGreaterThan(1000);
    expect(FILES.flatMap((file) => typedIn(file, read(file)))).toEqual([]);
    expect(FILES.filter(hasName)).toEqual([]);
  }, 30_000);

  it.each(locales)(`is typed in nowhere in messages/%s.json; write ${PRODUCT_NAME_MARKER}`, (locale) => {
    const messages = flat(JSON.parse(read(`messages/${locale}.json`)));
    expect(messages.filter(([, text]) => hasName(text))).toEqual([]);
    expect(messages.filter(([, text]) => hasFormerName(text)).map(([key]) => key)).toEqual(FORMER_NAME ? FORMER_NAME_MESSAGES : []);
  });

  it("is found in every kind of text, and not in a comment", () => {
    const wrong = [`const a = "${PRODUCT_NAME}'s settings";`, `const b = <p>{t("a")} ${PRODUCT_NAME}</p>;`, `const c = "Saved.\\n${PRODUCT_NAME} is ready";`];
    for (const file of ["src/a.tsx", "src/__tests__/a.test.tsx"]) {
      expect(typedIn(file, wrong.join("\n"))).toEqual([1, 2, 3].map((line) => `${file}:${line}`));
      for (const line of wrong) expect(typedIn(file, line), line).toHaveLength(1);
    }
    expect(typedIn("src/a.tsx", `// ${PRODUCT_NAME} runs without Redis.`)).toEqual([]);
  });

  it.each(OTHER_NAMES)("is not a former name either, outside of tests, commands and names in the code: %s", (former) => {
    const wrong = [
      `const a = "Open ${former}";`,
      "const b = `${a} | " + former + "`;",
      `const c = <p>Welcome to ${former}</p>;`,
      `const d = <img alt="${former}" />;`,
      `const e = /in ${former}\\./;`,
      `const f = "Saved.\\n${former} is ready";`,
      // A name that works today does not hide the old name beside it, and only its exact form is allowed.
      `const g = "Chorus-Task: 1 in ${former}";`,
      `const h = "${former}-Task list";`,
    ];
    expect(typedIn("src/a.tsx", wrong.join("\n"))).toEqual(wrong.map((_, index) => `src/a.tsx:${index + 1}`));
    expect(typedIn("src/__tests__/a.test.tsx", wrong.join("\n"))).toEqual([]);
    for (const line of wrong) expect(typedIn("src/a.tsx", line), line).toHaveLength(1);
    const right = [
      `// ${former} runs without Redis.`,
      `import { ${former}Link } from "@/components/chorus-link";`,
      'const a = "chorus agents add"; const b = process.env.CHORUS_URL; const c = "chorus_checkin()";',
      `const d = "X-Chorus-Project";`,
      "const e = `Chorus-Task: ${taskUuid}`;",
    ];
    expect(typedIn("src/a.tsx", right.join("\n"))).toEqual([]);
  });

  it.each(["%에 오신 것을 환영합니다", "%へようこそ", "欢迎使用%。", "Welcome to %"])("is found next to the letters of every language: %s", (text) => {
    expect(hasName(text.replace("%", PRODUCT_NAME))).toBe(true);
    for (const former of OTHER_NAMES) expect(hasFormerName(text.replace("%", former))).toBe(true);
  });

  it("has no former name to look for when the list is empty", () => {
    expect(formerNames([])).toBeNull();
    expect(formerNames(["Harbor"])?.test("Open Harbor")).toBe(true);
  });

  it("is found in every spelling when it is no ordinary word", () => {
    for (const text of ["RiverBank", "Riverbank", "River Bank", "RIVERBANK", "river-bank-logo.tsx", "useRiverBank"]) {
      expect(spellings("RiverBank")?.test(text), text).toBe(true);
      expect(spellings("River Bank")?.test(text), text).toBe(true);
    }
    expect(spellings("Harbor")).toBeNull();
  });

  it("is put into the messages by everyone who loads them", () => {
    const loaders = FILES.filter((file) => {
      if (isTest(file)) return false;
      const source = read(file);
      return source.includes("messages/") && texts(file, source).some(({ text }) => /(?:^|\/)messages\/(?:\w+\.json)?$/.test(text));
    });
    expect(loaders.sort()).toEqual(["src/contexts/locale-context.tsx", "src/i18n/request.ts", "src/services/review-status.service.ts"]);
    for (const file of loaders) expect(read(file), file).toContain("withProductName(");
  });

  it("has only letters, digits, spaces and hyphens, which no message and no pattern reads as a sign", () => {
    expect(PRODUCT_NAME).toMatch(/^[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+)*$/u);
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
