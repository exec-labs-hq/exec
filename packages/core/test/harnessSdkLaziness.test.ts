/**
 * REV-024: vendor SDKs load with the first agent session, never at host start or during `detect()`.
 * The bundler evaluates a static import at start-up and a dynamic `import()` on first use, so the
 * guard is structural: no value import of a heavy SDK may appear anywhere in the host sources.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

const HOST_ROOT = join(import.meta.dirname, '..', 'src', 'harness-host');
const LAZY_SDKS = ['@agentclientprotocol/sdk', '@anthropic-ai/claude-agent-sdk'];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

/** True when the declaration survives type erasure, so the bundler would evaluate the SDK at start. */
function isValueImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return true; // `import 'sdk'` is a pure side effect.
  if (clause.isTypeOnly) return false;
  if (clause.name) return true;
  const bindings = clause.namedBindings;
  if (!bindings) return false;
  if (ts.isNamespaceImport(bindings)) return true;
  return bindings.elements.some((element) => !element.isTypeOnly);
}

function staticValueImports(file: string, specifiers: readonly string[]): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
  const found: string[] = [];
  source.forEachChild((node) => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return;
    if (specifiers.includes(node.moduleSpecifier.text) && isValueImport(node)) {
      found.push(`${relative(HOST_ROOT, file)} -> ${node.moduleSpecifier.text}`);
    }
  });
  return found;
}

test('no host source value-imports a lazily loaded vendor SDK', () => {
  const offenders = sources(HOST_ROOT).flatMap((file) => staticValueImports(file, LAZY_SDKS));
  assert.deepEqual(offenders, []);
});

test('the guard recognises value imports and ignores erased type imports', () => {
  const probe = (code: string) => {
    const source = ts.createSourceFile('probe.ts', code, ts.ScriptTarget.ES2022, true);
    const node = source.statements[0] as ts.ImportDeclaration;
    return isValueImport(node);
  };
  assert.equal(probe("import * as acp from '@agentclientprotocol/sdk';"), true);
  assert.equal(probe("import { query } from '@anthropic-ai/claude-agent-sdk';"), true);
  assert.equal(probe("import '@agentclientprotocol/sdk';"), true);
  assert.equal(probe("import type * as acp from '@agentclientprotocol/sdk';"), false);
  assert.equal(probe("import { type Query } from '@anthropic-ai/claude-agent-sdk';"), false);
  assert.equal(probe("import { type Query, query } from '@anthropic-ai/claude-agent-sdk';"), true);
});

test('the shared loader returns one SDK instance and fails loudly before it is awaited', async () => {
  const { acpSdk, loadAcpSdk } = await import('../src/harness-host/transport/acpSdk.js');
  assert.throws(() => acpSdk(), /not loaded/);
  const first = await loadAcpSdk();
  assert.equal(await loadAcpSdk(), first);
  assert.equal(acpSdk(), first);
  assert.equal(typeof first.ndJsonStream, 'function');
});
