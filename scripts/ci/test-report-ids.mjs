#!/usr/bin/env node
// Normalizes test output to "id<TAB>status<TAB>ms" lines so one commit can be compared across
// operating systems. Kinds: vitest-json, go-json, tap (node:test), playwright-list.
// Usage: test-report-ids.mjs <kind> <file>   |   test-report-ids.mjs diff <a.tsv> <b.tsv>
import { readFileSync } from 'node:fs';

const rows = [];
const add = (id, status, ms = 0) => rows.push({ id, status, ms: Math.round(ms) });

const parsers = {
  'vitest-json'(text) {
    for (const file of JSON.parse(text).testResults) {
      const path = file.name.replace(/^.*\/exec\/(?:exec\/)?/u, ''); // the checkout path differs per runner, the repo path does not
      for (const t of file.assertionResults) {
        add(`${path} > ${t.fullName}`, t.status === 'pending' ? 'skip' : t.status === 'passed' ? 'pass' : t.status, t.duration ?? 0);
      }
    }
  },
  'go-json'(text) {
    for (const line of text.split('\n')) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (e.Test && ['pass', 'fail', 'skip'].includes(e.Action)) add(`${e.Package} ${e.Test}`, e.Action, (e.Elapsed ?? 0) * 1000);
    }
  },
  tap(text) {
    const path = [];
    for (const line of text.split('\n')) {
      const sub = /^( *)# Subtest: (.*)$/u.exec(line);
      if (sub) { path[sub[1].length / 4] = sub[2]; continue; }
      const m = /^( *)(not )?ok \d+ - (.*?)(?: # (SKIP|TODO)\b.*)?$/u.exec(line);
      if (!m) continue;
      const depth = m[1].length / 4;
      add([...path.slice(0, depth), m[3]].join(' > '), m[4] ? 'skip' : m[2] ? 'fail' : 'pass');
    }
    // A suite row repeats its children, so only leaves are compared.
    const ids = rows.map((r) => r.id);
    for (let i = rows.length - 1; i >= 0; i -= 1) if (ids.some((o) => o.startsWith(`${rows[i].id} > `))) rows.splice(i, 1);
  },
  'playwright-list'(text) {
    const re = /^\s*([✓✘-])\s+\d+ \[(\w+)\] › (\S+?):\d+:\d+ › (.*?)(?: \(([\d.]+)(ms|s|m)\))?\s*$/u;
    for (const line of text.split('\n')) {
      const m = re.exec(line.replace(/^\S+Z\s/u, ''));
      if (!m) continue;
      const unit = { ms: 1, s: 1000, m: 60000 }[m[6]] ?? 1;
      add(`[${m[2]}] ${m[3]} > ${m[4]}`, m[1] === '✓' ? 'pass' : m[1] === '✘' ? 'fail' : 'skip', Number(m[5] ?? 0) * unit);
    }
  },
};

export function normalize(kind, text) {
  rows.length = 0;
  if (!parsers[kind]) throw new Error(`unknown kind ${kind}`);
  parsers[kind](text);
  return rows.map((r) => `${r.id}\t${r.status}\t${r.ms}`).sort().join('\n');
}

export function diff(a, b) {
  const parse = (t) => new Map(t.split('\n').filter(Boolean).map((l) => l.split('\t')).map(([id, st, ms]) => [id, { st, ms: Number(ms) }]));
  const [x, y] = [parse(a), parse(b)];
  const out = { onlyA: [], onlyB: [], statusDiffers: [], msA: 0, msB: 0 };
  for (const [id, v] of x) { out.msA += v.ms; if (!y.has(id)) out.onlyA.push(id); else if (y.get(id).st !== v.st) out.statusDiffers.push(`${id}: ${v.st} -> ${y.get(id).st}`); }
  for (const [id, v] of y) { out.msB += v.ms; if (!x.has(id)) out.onlyB.push(id); }
  return { ...out, totalA: x.size, totalB: y.size };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [kind, file, other] = process.argv.slice(2);
  if (kind === 'diff') console.log(JSON.stringify(diff(readFileSync(file, 'utf8'), readFileSync(other, 'utf8')), null, 2));
  else console.log(normalize(kind, readFileSync(file, 'utf8')));
}
