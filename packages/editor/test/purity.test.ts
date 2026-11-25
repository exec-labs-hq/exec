import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ESLINT_BIN = join(PACKAGE_ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js');

function lintSource(filename: string, code: string) {
  return spawnSync(process.execPath, [ESLINT_BIN, '--stdin', '--stdin-filename', filename], {
    cwd: PACKAGE_ROOT,
    input: code,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

test('src/ rejects node:* built-in imports via ESLint', () => {
  const result = lintSource('src/model/bad-node.ts', "import fs from 'node:fs';\nexport const read = fs.readFileSync;\n");
  assert.notEqual(result.status, 0, 'src/ must reject node:* imports');
  assert.match(result.stdout + result.stderr, /no-restricted-imports/u);
});

test('src/ rejects DOM globals via ESLint', () => {
  const result = lintSource('src/compile/bad-dom.ts', 'export const doc = document;\nexport const win = window;\n');
  assert.notEqual(result.status, 0, 'src/ must reject DOM globals');
  assert.match(result.stdout + result.stderr, /no-restricted-globals/u);
});
