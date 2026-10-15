#!/usr/bin/env node

/**
 * check-line-counts.mjs
 * Deterministic enforcement of modularity line budgets (<300 lines for newly added files).
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '../..');

const LINE_LIMIT = 300;

// Only files copied from the pinned engine are exempt. New Studio code retains
// the normal budget, including new files inside an upstream package.
function upstreamFiles() {
  const manifest = join(ROOT, 'packages/studio/fork-files.json');
  if (!existsSync(manifest)) return new Set();
  const provenance = JSON.parse(readFileSync(manifest, 'utf8'));
  if (provenance.upstreamCommit !== '1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c'
      || !Array.isArray(provenance.files)) {
    throw new Error('Invalid Studio upstream provenance');
  }
  const allowed = /^packages\/(scene-graph|core|kiwi|fig|pen|design-jsx|dom-css|emit)\//;
  return new Set(provenance.files.filter((file) =>
    typeof file === 'string' && allowed.test(file)
    && !file.split('/').some((segment) => segment === '..' || segment === '.')
  ).map((file) => `packages/studio/${file}`));
}
const copiedFiles = upstreamFiles();

function getTrackedFiles() {
  const gitFiles = (args) => execFileSync('git', args, { encoding: 'utf8', cwd: ROOT })
    .split('\0').filter(Boolean);
  const paths = new Set([
    ...gitFiles(['ls-files', '--others', '--exclude-standard', '-z']),
    ...gitFiles(['diff', '--cached', '--name-only', '--diff-filter=A', '-z']),
  ]);
  return [...paths]
    .filter((file) => /\.(ts|tsx|js|jsx|rs|go)$/.test(file))
    .filter((file) => !copiedFiles.has(file))
    .filter((file) => !file.includes('node_modules') && !file.includes('target'))
    .map((file) => join(ROOT, file))
    .filter(existsSync);
}

const filesToCheck = getTrackedFiles();
let violations = 0;

for (const file of filesToCheck) {
  try {
    const content = readFileSync(file, 'utf-8');
    const lineCount = content.split('\n').length - Number(content.endsWith('\n'));
    if (lineCount >= LINE_LIMIT) {
      console.error(`  [VIOLATION] ${file} has ${lineCount} lines (Budget is <${LINE_LIMIT} lines)`);
      violations++;
    }
  } catch {
    console.error(`[check-line-counts] Could not read ${file}`);
    violations++;
  }
}

if (violations > 0) {
  console.error(`[check-line-counts] ${violations} newly added file(s) exceed the ${LINE_LIMIT}-line modularity budget.`);
  console.error('Review docs/architecture/modularity.md for decomposition patterns.');
  process.exit(1);
} else {
  console.log(`[check-line-counts] Line budget check passed for newly created code.`);
}
