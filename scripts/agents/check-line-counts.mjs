#!/usr/bin/env node

/**
 * check-line-counts.mjs
 * Deterministic enforcement of modularity line budgets:
 * - Newly created files must stay strictly under 300 lines.
 * - Modified files must not cross 300 lines or grow when already >= 300 lines.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = process.env.EXEC_LINE_BUDGET_ROOT || join(__dirname, '../..');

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

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|rs|go)$/;
const countLines = (content) => content.split('\n').length - Number(content.endsWith('\n'));
const isEligible = (file) =>
  CODE_EXT.test(file) && !copiedFiles.has(file) && !file.includes('node_modules') && !file.includes('target');

function resolveBaseRef(argv, root = ROOT) {
  const idx = argv.indexOf('--base');
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
  try {
    return execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { encoding: 'utf8', cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'HEAD';
  }
}

function gitLines(root, args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

function baseLineCount(root, baseRef, relPath) {
  try {
    const prev = execFileSync('git', ['show', `${baseRef}:${relPath}`], { encoding: 'utf8', cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
    return countLines(prev);
  } catch {
    return null;
  }
}

export function checkLineBudgets({ root = ROOT, baseRef = resolveBaseRef(process.argv, root) } = {}) {
  const added = new Set([
    ...gitLines(root, ['ls-files', '--others', '--exclude-standard', '-z']),
    ...gitLines(root, ['diff', '--cached', '--name-only', '--diff-filter=A', '-z']),
    ...gitLines(root, ['diff', '--name-only', '--diff-filter=A', baseRef, '-z']),
  ]);
  const modified = new Set([
    ...gitLines(root, ['diff', '--cached', '--name-only', '--diff-filter=M', '-z']),
    ...gitLines(root, ['diff', '--name-only', '--diff-filter=M', baseRef, '-z']),
  ]);

  const violations = [];
  for (const rel of [...added].filter(isEligible)) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    const lines = countLines(readFileSync(full, 'utf8'));
    if (lines >= LINE_LIMIT) {
      violations.push(`  [NEW >= ${LINE_LIMIT}] ${rel} has ${lines} lines (budget is <${LINE_LIMIT})`);
    }
  }
  for (const rel of [...modified].filter((f) => !added.has(f) && isEligible(f))) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    const lines = countLines(readFileSync(full, 'utf8'));
    if (lines < LINE_LIMIT) continue;
    const prev = baseLineCount(root, baseRef, rel);
    if (prev !== null && lines > prev) {
      const reason = prev < LINE_LIMIT ? `crossed ${LINE_LIMIT} (was ${prev})` : `grew above ${prev} on >=${LINE_LIMIT}-line file`;
      violations.push(`  [MODIFIED GROWTH] ${rel} has ${lines} lines (${reason})`);
    }
  }
  return violations;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(__filename) === realpathSync(process.argv[1])) {
  const violations = checkLineBudgets();
  if (violations.length > 0) {
    for (const line of violations) console.error(line);
    console.error(`[check-line-counts] ${violations.length} file(s) violate the ${LINE_LIMIT}-line modularity budget.`);
    console.error('Review docs/architecture/modularity.md for decomposition patterns.');
    process.exit(1);
  }
  console.log('[check-line-counts] Line budget check passed for newly created and modified code.');
}
