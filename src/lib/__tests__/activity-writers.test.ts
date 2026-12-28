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
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (filename) => filename === path ? file : undefined;
  const checker = ts.createProgram([path], options, host).getTypeChecker();

  function binding(node: ts.Node): ts.Symbol | undefined {
    if (!ts.isIdentifier(node)) return;
    if (ts.isShorthandPropertyAssignment(node.parent)) {
      return checker.getShorthandAssignmentValueSymbol(node.parent);
    }
    return checker.getSymbolAtLocation(node);
  }

  function resolveLocal(node: ts.Expression): ts.Expression {
    const seen = new Set<ts.Symbol>();
    for (let symbol = binding(node); symbol && !seen.has(symbol); symbol = binding(node)) {
      const declaration = symbol.valueDeclaration;
      if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) break;
      seen.add(symbol);
      node = declaration.initializer;
    }
    return node;
  }

  function referenceToDelegate(node: ts.Expression): boolean {
    const resolved = resolveLocal(node);
    const declaration = binding(resolved)?.valueDeclaration;
    return member(resolved)?.name === "activity" ||
      (declaration !== undefined && ts.isBindingElement(declaration) &&
        nameOf(declaration.propertyName ?? declaration.name) === "activity");
  }

  const mutationPayloads = new Set<ts.Node>();
  function markPayload(node: ts.Node) {
    if (mutationPayloads.has(node)) return;
    mutationPayloads.add(node);
    if (ts.isIdentifier(node)) markPayload(resolveLocal(node));
    ts.forEachChild(node, markPayload);
  }

  const markedArgs = new Set<ts.Expression>();
  function markWriteFields(args: ts.Expression) {
    const resolved = resolveLocal(args);
    if (markedArgs.has(resolved) || !ts.isObjectLiteralExpression(resolved)) return;
    markedArgs.add(resolved);
    for (const field of resolved.properties) {
      if (ts.isSpreadAssignment(field)) {
        markWriteFields(field.expression);
      } else if (["data", "create", "update"].includes(nameOf(field.name) ?? "")) {
        if (ts.isPropertyAssignment(field)) markPayload(field.initializer);
        if (ts.isShorthandPropertyAssignment(field)) markPayload(field.name);
      }
    }
  }

  function markNestedWrites(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const operation = member(node.expression);
      const model = operation && member(operation.receiver)?.name;
      if (operation && model && activityRelationOwners.has(model) &&
          (insertMethods.has(operation.name) || operation.name === "update") && node.arguments[0]) {
        markWriteFields(node.arguments[0]);
      }
    }
    ts.forEachChild(node, markNestedWrites);
  }
  markNestedWrites(file);

  const untyped: string[] = [];

  function visit(node: ts.Node) {
    const access = member(node);
    const directInsert = access && insertMethods.has(access.name) && referenceToDelegate(access.receiver);
    const extractedInsert = ts.isVariableDeclaration(node) && node.initializer &&
      referenceToDelegate(node.initializer) && ts.isObjectBindingPattern(node.name) &&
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
  'function add() { const nested = { create: { action: "unmapped" } }; tx.project.update({ where, data: { activities: nested } }); } function link() { const nested = { connect: { uuid } }; tx.project.update({ where, data: { activities: nested } }); }',
  'tx.taskAssignmentDelivery.create({ data: { activity: { create: { action: "unmapped" } } } });',
  'tx.$executeRawUnsafe(\'INSERT INTO public."Activity" (action) VALUES ($1)\', "unmapped");',
])("rejects an untyped Activity insert in %s", (source) => {
  expect(untypedInserts(source, "probe.ts")).toEqual(["probe.ts:1"]);
});

it("allows reading an Activity relation alongside a write", () => {
  const options = 'tx.project.update({ where, data: { name: "Updated" }, include: { activities: true } });';
  expect(untypedInserts(options, "probe.ts")).toEqual([]);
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
