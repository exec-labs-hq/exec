import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, test } from 'vitest';

const featuresRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const forbidden = new Set(['loops', 'runs', 'orchestration', 'goals']);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Parse module edges so comments, copy, and fixture values are not imports. */
function importSpecifiers(path: string, text = readFileSync(path, 'utf8')): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];
  const add = (node: ts.Node | undefined): void => {
    if (node && ts.isStringLiteralLike(node)) specifiers.push(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression);
    }
    if (ts.isCallExpression(node) && (
      node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require')
    )) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

for (const feature of ['plans', 'reviews']) {
  test(`${feature} imports no Loop, Run, orchestration, or goal feature`, () => {
    const violations = sourceFiles(join(featuresRoot, feature)).flatMap((path) =>
      importSpecifiers(path)
        .filter((specifier) => specifier.split(/[\\/]/).some((segment) => forbidden.has(segment.replace(/\.[cm]?[jt]sx?$/, ''))))
        .map((specifier) => `${relative(featuresRoot, path)}: ${specifier}`),
    );
    expect(violations).toEqual([]);
  });
}

test('plans/model imports reviews only through its pure model-public barrel', () => {
  const violations = sourceFiles(join(featuresRoot, 'plans/model')).flatMap((path) =>
    importSpecifiers(path)
      .filter((specifier) => specifier.split(/[\\/]/).includes('reviews') && !specifier.endsWith('/reviews/model-public.js'))
      .map((specifier) => `${relative(featuresRoot, path)}: ${specifier}`),
  );
  expect(violations).toEqual([]);
});

test('the boundary scanner includes inline type imports and ignores comments', () => {
  const source = `// import '../runs/public.js';
    type Forbidden = import('../loops/public.js').Loop;
    import type { Worker } from '../orchestration/public.js';`;
  expect(importSpecifiers('probe.ts', source)).toEqual([
    '../loops/public.js', '../orchestration/public.js',
  ]);
});
