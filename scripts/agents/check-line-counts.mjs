#!/usr/bin/env node

/**
 * check-line-counts.mjs
 * Deterministic enforcement of modularity line budgets:
 * - Newly created files must stay strictly under 300 lines.
 * - Modified files must not cross 300 lines or grow when already >= 300 lines.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = process.env.EXEC_LINE_BUDGET_ROOT || join(__dirname, '../..');

const LINE_LIMIT = 300;

// Only files copied from the pinned engine are exempt. New Studio code retains
// the normal budget, including new files inside an upstream package.
function upstreamFiles(root = ROOT) {
  const manifest = join(root, 'packages/studio/fork-files.json');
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

// Only locked upstream runtime bundles under packages/editor/vendor/ are exempt.
// Authored packages/editor/{src,test,scripts} files retain the 300-line budget.
function vendoredVideoFiles(root = ROOT) {
  const lockPath = join(root, 'packages/editor/vendor.lock.json');
  if (!existsSync(lockPath)) return new Set();
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  if (!Array.isArray(lock.files)) {
    throw new Error('Invalid Video vendor lockfile');
  }
  const allowed = /^vendor\/[^/]+$/;
  const exempt = new Set();
  for (const entry of lock.files) {
    if (typeof entry?.file !== 'string' || !allowed.test(entry.file)) continue;
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(entry.sha256)) continue;
    const full = join(root, 'packages/editor', entry.file);
    if (!existsSync(full)) continue;
    const actual = createHash('sha256').update(readFileSync(full)).digest('hex');
    if (actual === entry.sha256) {
      exempt.add(`packages/editor/${entry.file}`);
    }
  }
  return exempt;
}

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|rs|go|swift|m)$/;
const countLines = (content) => content.split('\n').length - Number(content.endsWith('\n'));
// Emitted by a generator from a schema: its length follows the schema, so the schema is what is reviewed.
const GENERATED = /\.generated\.[a-z]+$/;
const isEligible = (file, exemptFiles) =>
  CODE_EXT.test(file) && !GENERATED.test(file) && !exemptFiles.has(file) && !file.includes('node_modules') && !file.includes('target');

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
  const exemptFiles = new Set([...upstreamFiles(root), ...vendoredVideoFiles(root)]);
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
  for (const rel of [...added].filter((f) => isEligible(f, exemptFiles))) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    const lines = countLines(readFileSync(full, 'utf8'));
    if (lines >= LINE_LIMIT) {
      violations.push(`  [NEW >= ${LINE_LIMIT}] ${rel} has ${lines} lines (budget is <${LINE_LIMIT})`);
    }
  }
  for (const rel of [...modified].filter((f) => !added.has(f) && isEligible(f, exemptFiles))) {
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
