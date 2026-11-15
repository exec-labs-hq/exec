import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BUILTINS,
  CATALOG,
  buildChart,
  hasLesson,
  initialState,
  layoutGraph,
  mergeState,
  parseMarkup,
  resolveView,
  splitMessage,
} from '../src/exec-ui/index.js';
import { intelligentUiDeveloperInstructions } from '../src/harness-host/mcp/intelligentUiInstructions.js';

const execUiDir = join(dirname(fileURLToPath(import.meta.url)), '../src/exec-ui');

test('exec-ui stays a pure zero-dependency language module with only relative ./ imports', () => {
  const files = readdirSync(execUiDir).filter((name) => name.endsWith('.ts'));
  assert.ok(files.length >= 16);
  const specifiers = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(['"]([^'"]+)['"]\)/g;
  for (const file of files) {
    const source = readFileSync(join(execUiDir, file), 'utf8');
    for (const match of source.matchAll(specifiers)) {
      const target = match[1] ?? match[2] ?? '';
      assert.match(target, /^\.\/[a-z-]+\.js$/, `${file} imported forbidden specifier "${target}"`);
    }
  }
});

test('exec-ui parses, evaluates, charts, and lays out graphs directly inside packages/core', () => {
  const reply = [
    'Overview.',
    '```exec-ui',
    '{@state seats = 4}',
    '<lesson title="Plan">',
    '  <scene say="Four seats cost forty.">',
    '    <stat label="Total" value={seats * 10}/>',
    '    <chart data={[{ month: "Jan", cost: seats * 10 }]} x="month" y="cost"/>',
    '    <graph nodes={["Client", "Server"]} edges={[{ from: "Client", to: "Server", label: "RPC" }]}/>',
    '  </scene>',
    '</lesson>',
    '```',
  ].join('\n');

  assert.equal(hasLesson(reply), true);
  const segments = splitMessage(reply);
  assert.equal(segments.length, 2);
  assert.equal(segments[1]?.kind, 'view');

  const doc = parseMarkup(segments[1]!.source);
  const start = initialState(doc);
  const resolved = resolveView(doc, mergeState(start.values, { seats: 6 }));
  assert.deepEqual([...doc.diagnostics, ...start.diagnostics, ...resolved.diagnostics], []);
  const scene = resolved.elements[0]?.children[0];
  assert.equal(scene?.children[0]?.props.value, 60);

  const chart = buildChart([{ month: 'Jan', cost: 60 }], 'month', 'cost');
  assert.deepEqual(chart?.series[0]?.values, [60]);
  const graph = layoutGraph(['Client', 'Server'], [{ from: 'Client', to: 'Server', label: 'RPC' }], 'row');
  assert.equal(graph?.edges.length, 1);
});

test('developer instructions stay in bidirectional sync with CATALOG and BUILTINS', () => {
  const instructions = intelligentUiDeveloperInstructions();
  const namedTags = new Set([...instructions.matchAll(/<([a-z]+)[ >/]/g)].map((m) => m[1]!));
  assert.deepEqual(namedTags, new Set(Object.keys(CATALOG)));

  const fnLine = instructions.split('\n').find((line) => line.startsWith('Functions:')) ?? '';
  const namedFns = new Set(
    [...fnLine.matchAll(/\b([a-zA-Z]+)(?=[( ])/g)].map((m) => m[1]!).filter((name) => name !== 'Functions'),
  );
  assert.deepEqual(namedFns, new Set(Object.keys(BUILTINS)));
});
