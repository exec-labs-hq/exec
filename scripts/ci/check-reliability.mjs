#!/usr/bin/env node
/**
 * Targeted static guardrail for operation reliability boundaries.
 *
 * This is deliberately not a pretend semantic analyzer. It catches a small set
 * of high-signal constructs and requires every current occurrence to have an
 * exact source fingerprint plus a rationale in reliability-allowlist.json.
 * Refactors therefore fail closed until the boundary is reviewed again.
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const root = path.resolve(import.meta.dirname, '../..');
const allowlistPath = path.join(root, 'scripts', 'ci', 'reliability-allowlist.json');
const sourceRoots = [
  'apps/desktop/src-tauri/src',
  'apps/desktop/src-tauri/crates/exec-domain/src',
  'apps/desktop/ui',
  'packages/core/src',
  'packages/engine/execd/src',
  'services/api',
  'scripts',
];
const extensions = new Set(['.rs', '.ts', '.tsx', '.go', '.js', '.mjs', '.sh']);
const ignoredSegments = new Set(['node_modules', 'dist', 'target', 'vendor', '.git']);

const rules = [
  {
    id: 'blocking-native-api',
    test: (line) => /\bblocking_(?:pick|save|open|show|request)[A-Za-z0-9_]*/.test(line),
    description: 'blocking native API on a request/event path',
  },
  {
    id: 'direct-process-wait',
    test: (line, file) =>
      !file.endsWith('/operation/process.rs') &&
      // `bounded_command` is the reviewed synchronous supervisor for startup
      // and blocking-worker probes. Its direct reap follows its own deadline,
      // process-group termination, and bounded pipe-drain contract.
      !file.endsWith('/bounded_command.rs') &&
      !/^\s*\/\//.test(line) &&
      /(?:\.output\s*\(\s*\)|\bchild\.(?:wait|wait_with_output)\s*\(\s*\))/.test(line) &&
      (file.endsWith('.rs') || file.endsWith('.ts') || file.endsWith('.tsx')),
    description: 'direct child-process wait outside a reviewed supervisor',
  },
  {
    id: 'node-child-process-boundary',
    test: (line, file) =>
      (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.js') || file.endsWith('.mjs')) &&
      /(?:from\s+['"](?:node:)?child_process['"]|require\(['"](?:node:)?child_process['"]\))/.test(line),
    description: 'Node child-process boundary requiring timeout/cancel/output review',
  },
  {
    id: 'empty-catch',
    test: (line, file) =>
      (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.js') || file.endsWith('.mjs')) &&
      /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(line),
    description: 'empty catch without an explicit failure disposition',
  },
  {
    id: 'empty-promise-catch',
    test: (line, file) =>
      (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.js') || file.endsWith('.mjs')) &&
      /\.catch\(\s*\([^)]*\)\s*=>\s*\{\s*\}\s*\)/.test(line),
    description: 'empty Promise rejection handler without an explicit disposition',
  },
];

async function walk(relativeDirectory) {
  const absoluteDirectory = path.join(root, relativeDirectory);
  const entries = await readdir(absoluteDirectory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (ignoredSegments.has(entry.name)) continue;
    const relative = path.posix.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(relative)));
    else if (entry.isFile() && extensions.has(path.extname(entry.name))) files.push(relative);
  }
  return files;
}

function fingerprint(line) {
  return line.trim().replace(/\s+/g, ' ');
}

const files = (await Promise.all(sourceRoots.map(walk))).flat().sort();
const findings = [];
for (const file of files) {
  const lines = (await readFile(path.join(root, file), 'utf8')).split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const rule of rules) {
      if (rule.test(line, file)) {
        findings.push({ rule: rule.id, file, line: index + 1, fingerprint: fingerprint(line) });
      }
    }
  });
}

if (process.argv.includes('--report')) {
  process.stdout.write(`${JSON.stringify(findings, null, 2)}\n`);
  process.exit(0);
}

const allowlist = JSON.parse(await readFile(allowlistPath, 'utf8'));
const keyOf = (value) => `${value.rule}\u0000${value.file}\u0000${value.fingerprint}`;
const approved = new Map(allowlist.entries.map((entry) => [keyOf(entry), entry]));
const findingCounts = new Map();
for (const finding of findings) findingCounts.set(keyOf(finding), (findingCounts.get(keyOf(finding)) ?? 0) + 1);
const unapproved = findings.filter((finding) => {
  const entry = approved.get(keyOf(finding));
  return !entry || findingCounts.get(keyOf(finding)) > (entry.maxOccurrences ?? 1);
});
const activeKeys = new Set(findings.map(keyOf));
const stale = allowlist.entries.filter((entry) => !activeKeys.has(keyOf(entry)));

if (unapproved.length > 0 || stale.length > 0) {
  if (unapproved.length > 0) {
    console.error('Unreviewed reliability findings:');
    for (const finding of unapproved) {
      console.error(`  ${finding.file}:${finding.line} [${finding.rule}] ${finding.fingerprint}`);
    }
  }
  if (stale.length > 0) {
    console.error('Stale reliability allowlist entries (remove them):');
    for (const entry of stale) console.error(`  ${entry.file} [${entry.rule}] ${entry.fingerprint}`);
  }
  process.exit(1);
}

const ruleSummary = new Map();
for (const finding of findings) ruleSummary.set(finding.rule, (ruleSummary.get(finding.rule) ?? 0) + 1);
console.log(
  `Reliability audit passed: ${findings.length} reviewed finding(s), ` +
    `${rules.length} rule(s), ${files.length} source file(s).`,
);
for (const [rule, count] of [...ruleSummary].sort()) console.log(`  ${rule}: ${count}`);
