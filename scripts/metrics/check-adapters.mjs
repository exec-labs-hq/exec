#!/usr/bin/env node
/**
 * Enforces the metrics boundaries that the type system cannot:
 *
 * - Only the adapters talk to Prometheus or to the native `metric_record` command.
 * - Every metric in the catalog is recorded somewhere. A metric nobody records is
 *   a dashboard panel that is always empty, so it is removed, not kept "for later".
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadCatalog } from './catalog.mjs';
import { goIdent } from './render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE = /\.(go|rs|ts|tsx|mjs)$/u;
const TEST = /(_test\.go|\.test\.(ts|tsx|mjs)|\/tests?\/|\/__tests__\/|\/tests\.rs$|_tests\.rs$|\/e2e\/)/u;
const GENERATED = /(catalog_gen\.(go|rs)|catalog\.generated\.ts)$/u;

/** Forbidden outside the listed prefixes. */
export const BOUNDARIES = [
  { pattern: /github\.com\/prometheus\//u, ext: /\.go$/u, allowed: ['services/api/internal/metrics/'], what: 'a Prometheus import' },
  { pattern: /(?<![\w:])(?:::\s*)?(?:prometheus|prometheus_client)\s*::|\bextern\s+crate\s+(?:prometheus|prometheus_client)\b/u, ext: /\.rs$/u, allowed: ['packages/runtime-metrics/'], what: 'a Prometheus collector' },
  { pattern: /(?<![\w:])(?:::\s*)?metrics\s*::\s*(?:counter|gauge|histogram|describe_counter|describe_gauge|describe_histogram)\s*!|\buse\s+(?:::\s*)?metrics\s*::|\bextern\s+crate\s+metrics\b/u, ext: /\.rs$/u, allowed: ['packages/runtime-metrics/'], what: 'the metrics facade' },
  { pattern: /['"`]metric_record['"`]/u, ext: /\.(ts|tsx)$/u, allowed: ['apps/desktop/ui/platform/metrics/'], what: 'the metric_record command' },
  { pattern: /catalog\.generated(\.js)?['"`]/u, ext: /\.(ts|tsx)$/u, allowed: ['apps/desktop/ui/platform/metrics/', 'packages/core/src/metrics/', 'packages/core/src/harness-host/sessionMetrics.ts', 'packages/core/src/voice-input/voiceMetrics.ts'], what: 'the generated catalog' },
];

/** Adapter definitions, validators, and dispatchers that are not metric producers. */
const ADAPTER_PLUMBING = [
  'packages/core/src/metrics/',
  'packages/runtime-metrics/',
  'apps/desktop/ui/platform/metrics/',
  'apps/desktop/src-tauri/src/metrics/commands.rs',
  'apps/desktop/src-tauri/src/metrics/settings.rs',
  'apps/desktop/src-tauri/src/metrics/upload.rs',
  'apps/desktop/src-tauri/src/metrics/run.rs',
  'services/api/internal/metrics/fleet.go',
];

function sourceFiles() {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0')
    .filter((file) => file && SOURCE.test(file) && !file.includes('node_modules/') && !file.startsWith('scripts/'));
}

/** Strips `//` and `/* ... *\/` comments while keeping string and template literals intact. */
export function stripComments(source, file = '') {
  const isRust = file.endsWith('.rs');
  const isGo = file.endsWith('.go');
  const templateBraces = [];
  let out = '';
  let i = 0;
  const n = source.length;

  const scanTemplateChunk = () => {
    while (i < n) {
      const c = source[i];
      if (c === '\\' && i + 1 < n) { out += c + source[i + 1]; i += 2; continue; }
      if (c === '`') { out += '`'; i++; return; }
      if (c === '$' && source[i + 1] === '{') { out += '${'; i += 2; templateBraces.push(0); return; }
      out += c;
      i++;
    }
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      out += ' ';
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      out += ' ';
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (isRust && source[i] === '/' && source[i + 1] === '*') { depth++; i += 2; }
        else if (source[i] === '*' && source[i + 1] === '/') { depth--; i += 2; }
        else { if (source[i] === '\n') out += '\n'; i++; }
      }
      continue;
    }
    if (templateBraces.length > 0 && ch === '{') {
      templateBraces[templateBraces.length - 1]++;
      out += ch;
      i++;
      continue;
    }
    if (templateBraces.length > 0 && ch === '}') {
      if (templateBraces[templateBraces.length - 1] > 0) {
        templateBraces[templateBraces.length - 1]--;
        out += ch;
        i++;
      } else {
        templateBraces.pop();
        out += '}';
        i++;
        scanTemplateChunk();
      }
      continue;
    }
    if (isRust && ch === 'r' && (next === '"' || next === '#')) {
      let j = i + 1;
      while (j < n && source[j] === '#') j++;
      if (source[j] === '"') {
        const close = `"${'#'.repeat(j - (i + 1))}`;
        const end = source.indexOf(close, j + 1);
        if (end === -1) { out += source.slice(i); break; }
        out += source.slice(i, end + close.length);
        i = end + close.length;
        continue;
      }
    }
    if (ch === '"') {
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < n) { out += source[i]; i++; }
        else if (c === '"' || (!isRust && c === '\n')) break;
      }
      continue;
    }
    if (ch === "'") {
      if (isRust) {
        const charLit = /^'(?:\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|.)|[^'\\\n])'/u.exec(source.slice(i));
        if (charLit) { out += charLit[0]; i += charLit[0].length; continue; }
        out += ch;
        i++;
        continue;
      }
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < n) { out += source[i]; i++; }
        else if (c === "'" || c === '\n') break;
      }
      continue;
    }
    if (ch === '`' && !isRust) {
      if (isGo) {
        const end = source.indexOf('`', i + 1);
        if (end === -1) { out += source.slice(i); break; }
        out += source.slice(i, end + 1);
        i = end + 1;
      } else {
        out += '`';
        i++;
        scanTemplateChunk();
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Removes inline `#[cfg(test)]` blocks in Rust files so unit tests do not count as production callers. */
function stripRustCfgTest(source) {
  const attr = /#\[\s*cfg\s*\(\s*test\s*\)\s*\]/gu;
  let out = '';
  let cursor = 0;
  for (let match = attr.exec(source); match; match = attr.exec(source)) {
    if (match.index < cursor) continue;
    out += source.slice(cursor, match.index);
    let i = match.index + match[0].length;
    while (i < source.length && source[i] !== '{' && source[i] !== ';') i++;
    if (source[i] === ';') { cursor = i + 1; continue; }
    let depth = 0;
    while (i < source.length) {
      if (source[i] === '"') {
        i++;
        while (i < source.length && source[i] !== '"') { i += source[i] === '\\' ? 2 : 1; }
      } else if (source[i] === '{') depth++;
      else if (source[i] === '}') { depth--; if (depth === 0) { i++; break; } }
      i++;
    }
    cursor = i;
  }
  return out + source.slice(cursor);
}

function productionSource(text, file) {
  const stripped = stripComments(text, file);
  return file.endsWith('.rs') ? stripRustCfgTest(stripped) : stripped;
}

/** Returns one message per boundary violation. `read` is injectable for tests. */
export function boundaryViolations(files, read) {
  const found = [];
  for (const file of files) {
    if (GENERATED.test(file) || TEST.test(`/${file}`)) continue;
    const text = productionSource(read(file), file);
    for (const rule of BOUNDARIES) {
      if (!rule.ext.test(file) || rule.allowed.some((prefix) => file.startsWith(prefix))) continue;
      if (rule.pattern.test(text)) found.push(`${file}: ${rule.what} belongs in the metrics adapter, not feature code`);
    }
  }
  return found;
}

/** Returns the catalog metrics that no production source records. */
export function unrecordedMetrics(catalog, files, read) {
  const goFiles = [];
  const rustFiles = [];
  const tsFiles = [];
  for (const file of files) {
    if (GENERATED.test(file) || TEST.test(`/${file}`) || ADAPTER_PLUMBING.some((prefix) => file.startsWith(prefix))) continue;
    const clean = productionSource(read(file), file);
    if (file.endsWith('.go')) goFiles.push(clean);
    else if (file.endsWith('.rs')) rustFiles.push(clean);
    else tsFiles.push(clean);
  }
  const goCorpus = goFiles.join('\n');
  const rustCorpus = rustFiles.join('\n');
  const tsCorpus = tsFiles.join('\n');
  const rustConst = (name) => name.replace(/^exec_/u, '').toUpperCase();
  return catalog.metrics
    .filter((m) => {
      const goName = goIdent(m.name);
      const rsName = rustConst(m.name);
      const inGo = new RegExp(
        `(?:\\.(?:Inc|Add|Set|Observe)\\s*\\(\\s*(?:metrics\\.)?${goName}\\b`
          + `|prometheus\\.NewDesc\\s*\\(\\s*string\\(\\s*(?:metrics\\.)?${goName}\\s*\\)`
          + `|\\.byName\\[\\s*(?:metrics\\.)?${goName}\\s*\\])`,
        'u',
      ).test(goCorpus);
      const inRust = new RegExp(
        `(?:exec_runtime_metrics::|\\b)(?:inc|add|observe)\\s*\\(\\s*(?:exec_runtime_metrics::)?${rsName}\\b`,
        'u',
      ).test(rustCorpus);
      const inTs = new RegExp(`\\.(?:inc|observe)\\s*\\(\\s*['"\`]${m.name}['"\`]`, 'u').test(tsCorpus);
      return !inGo && !inRust && !inTs;
    })
    .map((m) => m.name);
}

function main() {
  const files = sourceFiles();
  const read = (file) => { try { return readFileSync(join(ROOT, file), 'utf8'); } catch { return ''; } };
  const catalog = loadCatalog(join(ROOT, 'packages/core/src/metrics/catalog.json'));
  const problems = [
    ...boundaryViolations(files, read),
    ...unrecordedMetrics(catalog, files, read).map((name) => `${name}: in the catalog but recorded nowhere; record it or remove it`),
  ];
  if (problems.length > 0) {
    console.error(`Metrics boundary check failed:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
