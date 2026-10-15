// Boundary scanner over the ACTUAL TypeScript syntax tree (Desktop's installed typescript): it flags real import/export/
// dynamic-import/require specifiers and real identifier/call use, never text inside string literals or comments. A static
// string that merely CONTAINS code (e.g. the declared child hunks) is data, not an executing Host import.
import * as ts from "typescript";

const FORBIDDEN_SPECIFIER =
  /packages\/studio\/packages\/(host|project|tools)|@exec-studio\/(host|project|tools)|#host-tests|(^|\/)packages\/(host|project|tools)(\/|$)/;
const FORBIDDEN_IDENTIFIERS = new Set(["hostFixture", "HostRuntime"]);
const USER_PATH = /\/Users\//;

/** Returns human-readable offenders for one file's text. */
export function scanSource(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const offenders: string[] = [];
  const at = (node: ts.Node) => `${fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const specifier = (node: ts.Node, value: string) => { if (FORBIDDEN_SPECIFIER.test(value)) offenders.push(`${at(node)} forbidden specifier "${value}"`); };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier))
      specifier(node, node.moduleSpecifier.text);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression))
      specifier(node, node.moduleReference.expression.text);
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      if (isImport || isRequire) {
        const first = node.arguments[0];
        if (first && ts.isStringLiteralLike(first)) specifier(node, first.text);
        else offenders.push(`${at(node)} ${isImport ? "dynamic import" : "require"} with a non-literal specifier`);
      }
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (name === "bundleHost") offenders.push(`${at(node)} call of the relative bundleHost`);
    }
    if (ts.isIdentifier(node) && FORBIDDEN_IDENTIFIERS.has(node.text)) offenders.push(`${at(node)} forbidden identifier ${node.text}`);
    if (ts.isStringLiteralLike(node) && USER_PATH.test(node.text) && !(ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)))
      offenders.push(`${at(node)} absolute user path literal`);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return offenders;
}
