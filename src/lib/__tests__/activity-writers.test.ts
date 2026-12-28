import { globSync, readFileSync } from "node:fs";
import { sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const insertMethods = new Set(["create", "createMany", "createManyAndReturn", "upsert", "connectOrCreate"]);
const activityRelations = new Set(["activity", "activities"]);
const activityRelationOwners = new Set(["company", "project", "taskAssignmentDelivery"]);
const sqlInsert = /\bINSERT\s+INTO\s+(?:(?:"[^"]+"|\w+)\s*\.\s*)?"?Activity\b/i;

function member(node: ts.Node): { receiver: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { receiver: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    return { receiver: node.expression, name: node.argumentExpression.text };
  }
}

function nameOf(node: ts.Node | undefined): string | undefined {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : undefined;
}

function untypedInserts(source: string, path: string): string[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const aliases = new Set<string>();
  const localValues = new Map<string, ts.Expression>();
  function collectBindings(node: ts.Node) {
    if (ts.isBindingElement(node) && nameOf(node.propertyName ?? node.name) === "activity" && ts.isIdentifier(node.name)) {
      aliases.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      localValues.set(node.name.text, node.initializer);
      if (member(node.initializer)?.name === "activity" || aliases.has(nameOf(node.initializer) ?? "")) {
        aliases.add(node.name.text);
      }
    }
    ts.forEachChild(node, collectBindings);
  }
  collectBindings(file);

  function resolveLocal(node: ts.Expression): ts.Expression {
    const seen = new Set<string>();
    while (ts.isIdentifier(node) && !seen.has(node.text)) {
      const value = localValues.get(node.text);
      if (!value) break;
      seen.add(node.text);
      node = value;
    }
    return node;
  }

  const mutationPayloads = new Set<ts.Node>();
  function markPayload(node: ts.Node) {
    if (mutationPayloads.has(node)) return;
    mutationPayloads.add(node);
    if (ts.isIdentifier(node)) markPayload(resolveLocal(node));
    ts.forEachChild(node, markPayload);
  }

  function markNestedWrites(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const operation = member(node.expression);
      const model = operation && member(operation.receiver)?.name;
      if (operation && model && activityRelationOwners.has(model) &&
          (insertMethods.has(operation.name) || operation.name === "update")) {
        node.arguments.forEach(markPayload);
      }
    }
    ts.forEachChild(node, markNestedWrites);
  }
  markNestedWrites(file);

  const untyped: string[] = [];
  const isDelegate = (node: ts.Node) => member(node)?.name === "activity" || aliases.has(nameOf(node) ?? "");

  function visit(node: ts.Node) {
    const access = member(node);
    const directInsert = access && insertMethods.has(access.name) && isDelegate(access.receiver);
    const extractedInsert = ts.isVariableDeclaration(node) && node.initializer &&
      isDelegate(node.initializer) && ts.isObjectBindingPattern(node.name) &&
      node.name.elements.some((method) => insertMethods.has(nameOf(method.propertyName ?? method.name) ?? ""));
    const relationValue = (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      activityRelations.has(nameOf(node.name) ?? "") &&
      resolveLocal(ts.isPropertyAssignment(node) ? node.initializer : node.name);
    const nestedInsert = relationValue && (ts.isObjectLiteralExpression(relationValue)
      ? relationValue.properties.some((method) => ts.isSpreadAssignment(method) || insertMethods.has(nameOf(method.name) ?? ""))
      : mutationPayloads.has(node));

    // The question-answer statement captures the mention revision in the same snapshot.
    const rawInsert = (ts.isStringLiteral(node) || ts.isTemplateLiteral(node)) && sqlInsert.test(node.getText());
    const actionArg = ts.isTemplateExpression(node) ? node.templateSpans[7]?.expression : undefined;
    const typedAnswerInsert = path === "src/services/question-round.service.ts" &&
      actionArg && ts.isSatisfiesExpression(actionArg) && actionArg.type.getText() === "ActivityAction";

    if (directInsert || extractedInsert || nestedInsert || (rawInsert && !typedAnswerInsert)) {
      untyped.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return untyped;
}

it.each([
  'tx.activity.create({ data: { action: "unmapped" } });',
  'const { activity: audit } = tx; audit.createMany({ data: rows });',
  'const audit = tx["activity"]; audit.upsert(args);',
  'const { create: insert } = tx.activity; insert(args);',
  'tx.project.update({ data: { activities: { create: { action: "unmapped" } } } });',
  'const nested = { create: { action: "unmapped" } }; tx.project.update({ where, data: { activities: nested } });',
  'const activities = { create: { action: "unmapped" } }; tx.project.update({ where, data: { activities } });',
  'tx.project.update({ where, data: { activities: nested } });',
  'const args = { where, data: { activities: nested } }; tx.project.update(args);',
  'const data = { activities: makeActivityWrites() }; tx.project.update({ where, data });',
  'tx.taskAssignmentDelivery.create({ data: { activity: { create: { action: "unmapped" } } } });',
  'tx.$executeRawUnsafe(\'INSERT INTO public."Activity" (action) VALUES ($1)\', "unmapped");',
])("rejects an untyped Activity insert in %s", (source) => {
  expect(untypedInserts(source, "probe.ts")).toEqual(["probe.ts:1"]);
});

it("routes Activity inserts through the typed writer", () => {
  const untyped: string[] = [];
  for (const filename of globSync("src/**/*.{ts,tsx}", {
    exclude: ["src/generated/**", "src/**/__tests__/**", "src/**/*.test.*"],
  })) {
    const path = filename.split(sep).join("/");
    if (path === "src/lib/activity-write.ts") continue;
    const source = readFileSync(filename, "utf8");
    if (/\bactivit(?:y|ies)\b/i.test(source)) untyped.push(...untypedInserts(source, path));
  }
  expect(untyped).toEqual([]);
}, 15_000);
