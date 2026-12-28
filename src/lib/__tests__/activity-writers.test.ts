import { globSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

function property(node: ts.Node): { receiver: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { receiver: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    return { receiver: node.expression, name: node.argumentExpression.text };
  }
}

it("routes Activity inserts through the typed writer", () => {
  const untyped: string[] = [];
  const insertMethods = ["create", "createMany", "createManyAndReturn", "upsert"];
  const sqlInsertPattern = /\bINSERT\s+INTO\s+(?:(?:"[^"]+"|\w+)\s*\.\s*)?"?Activity\b/i;
  for (const filename of globSync("src/**/*.{ts,tsx}", {
    exclude: ["src/generated/**", "src/**/__tests__/**", "src/**/*.test.*"],
  })) {
    const path = filename.split(sep).join("/");
    if (path === "src/lib/activity-write.ts") continue;
    const source = readFileSync(filename, "utf8");
    if (!/\.\s*activity\b|\[\s*["']activity["']\s*\]/.test(source) && !sqlInsertPattern.test(source)) continue;

    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      const access = property(node);
      const delegate = access && property(access.receiver);
      const directInsert = access && delegate?.name === "activity" && insertMethods.includes(access.name);

      // The question answer's single SQL statement captures the mention revision in the same snapshot.
      const sqlInsert = (ts.isStringLiteral(node) || ts.isTemplateLiteral(node)) &&
        sqlInsertPattern.test(node.getText());
      const actionArg = ts.isTemplateExpression(node) ? node.templateSpans[7]?.expression : undefined;
      const typedAnswerInsert = path === "src/services/question-round.service.ts" &&
        actionArg && ts.isSatisfiesExpression(actionArg) && actionArg.type.getText() === "ActivityAction";

      if (directInsert || (sqlInsert && !typedAnswerInsert)) {
        untyped.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }

  expect(untyped).toEqual([]);
}, 15_000);
