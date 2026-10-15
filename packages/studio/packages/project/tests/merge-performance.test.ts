import { execFile } from 'node:child_process';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { readProject, writeProject } from '../src';
import { createDefaultNode } from '@exec-studio/scene-graph';
import { encodeNodeForYjs } from '@exec-studio/sync/codec';
import { isEqual } from 'es-toolkit/predicate';
import { canonicalJSON, nonDefaultFields } from '../src/canonical';
import { fixture } from './fixture';

test('two branch edits to separate nodes merge as text and both survive reload', async () => {
  const f = await fixture(9);
  try {
    await writeProject(f.dir, f.project);
    const path = join(f.dir, 'pages/001-screens.jsonl');
    const base = join(f.dir, 'base.jsonl');
    const ours = join(f.dir, 'ours.jsonl');
    const theirs = join(f.dir, 'theirs.jsonl');
    await copyFile(path, base);
    const first = await readProject(f.dir);
    try {
      first.project.nodes.get('12:1')!.set('name', 'Ours');
      await writeProject(f.dir, first.project);
      await copyFile(path, ours);
    } finally { first.project.doc.destroy(); }
    await copyFile(base, path);
    const second = await readProject(f.dir);
    try {
      second.project.nodes.get('12:9')!.set('width', 321);
      await writeProject(f.dir, second.project);
      await copyFile(path, theirs);
    } finally { second.project.doc.destroy(); }
    const merged = await promisify(execFile)('git', ['merge-file', '--stdout', ours, base, theirs]);
    await writeFile(path, merged.stdout);
    const result = await readProject(f.dir);
    try {
      expect(result.project.nodes.get('12:1')!.get('name')).toBe('Ours');
      expect(result.project.nodes.get('12:9')!.get('width')).toBe(321);
      expect(result.conflicts).toEqual([]);
    } finally { result.project.doc.destroy(); }
    expect(await readFile(base, 'utf8')).not.toContain('Ours');
  } finally { await f.cleanup(); }
});

test('default elision retains raw equality for actual node data before rounding', () => {
  const node = createDefaultNode(() => '12:1', 'TEXT');
  const baseline = encodeNodeForYjs(node);
  const nullPrototype = Object.assign(Object.create(null), structuredClone(node.source));
  const undefinedMarker = structuredClone(node.source);
  undefinedMarker.fig.rawNodeFields.override = undefined;
  const symbolSource = Object.assign(structuredClone(node.source), { [Symbol('metadata')]: true });
  const overrides = encodeNodeForYjs(createDefaultNode(() => '12:2', 'INSTANCE', {
    instanceOverrides: { self: new Map([['maxLines', undefined]]), descendants: new Map() },
  })).instanceOverrides;
  const candidates: [string, unknown][] = [
    ['x', -0], ['opacity', 1.00001], ['textStyleId', null],
    ['source', nullPrototype], ['source', undefinedMarker], ['source', symbolSource],
    ['source', { ...node.source, fig: null }], ['source', Object.create({ custom: true })],
    ['fills', structuredClone(node.fills)], ['fills', [{ ...node.fills[0], opacity: 0.9 }]],
    ['instanceOverrides', overrides], ['fillGeometry', [{ windingRule: 'NONZERO', commandsBlob: new Uint8Array([1, 2, 255]) }]],
  ];
  for (const [key, value] of candidates) {
    const expected = isEqual(value, baseline[key]) ? {} : { [key]: value };
    expect(nonDefaultFields(node, [[key, value]])).toEqual(expected);
  }
  expect(canonicalJSON(nonDefaultFields(node, [['opacity', 1.00001], ['x', -0]]))).toBe('{"opacity":1}');
});

test('a 2,000-node project durably saves and reloads every node', async () => {
  const f = await fixture(2_000);
  try {
    const saved = await writeProject(f.dir, f.project);
    expect(saved.changedPaths).toHaveLength(2);
    const loaded = await readProject(f.dir);
    try {
      expect(loaded.conflicts).toEqual([]);
      expect(loaded.project.nodes.size).toBe(2_002);
      expect(loaded.project.meta.toJSON()).toEqual(f.project.meta.toJSON());
      expect(loaded.project.pages.toArray()).toEqual(f.project.pages.toArray());
      for (let index = 0; index < 2_000; index++) {
        const node = loaded.project.nodes.get(`12:${index + 1}`)!;
        expect(node.get('name')).toBe(`Card ${index + 1}`);
        expect(node.get('x')).toBe(Math.round((index * 12.345678 + Number.EPSILON) * 10_000) / 10_000);
      }
    } finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('default elision keeps Y.Map and iterable values and canonical bytes identical', () => {
  const node = createDefaultNode(() => '12:1', 'TEXT');
  const values = encodeNodeForYjs(node);
  const doc = new Y.Doc();
  const fields = doc.getMap<unknown>('fields');
  try {
    for (const [key, value] of Object.entries(values)) fields.set(key, value);
    const source = structuredClone(node.source);
    source.fig.rawNodeFields.override = undefined;
    const markedSource = Object.assign(structuredClone(node.source), { [Symbol('metadata')]: true });
    const cases: [string, unknown][] = [
      ['x', -0], ['opacity', 1.00001], ['textStyleId', null], ['source', source],
      ['source', markedSource], ['maxLines', undefined],
      ['source', { ...node.source, fig: { ...node.source.fig,
        rawNodeFields: Object.assign(Object.create(null), node.source.fig.rawNodeFields) } }],
      ['fillGeometry', [{ windingRule: 'NONZERO', commandsBlob: new Uint8Array([1, 2, 255]) }]],
    ];
    for (const [key, value] of cases) {
      fields.set(key, value);
      const array = [...fields.entries()];
      const expected = nonDefaultFields(node, array);
      const mapResult = nonDefaultFields(node, fields);
      expect(mapResult).toEqual(expected);
      expect(canonicalJSON(mapResult)).toBe(canonicalJSON(expected));
      expect(nonDefaultFields(node, (function* () { yield* array; })())).toEqual(expected);
    }
    fields.delete('opacity');
    expect(nonDefaultFields(node, fields)).toEqual(nonDefaultFields(node, fields.entries()));
  } finally { doc.destroy(); }
});
