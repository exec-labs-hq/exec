import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  PROTOCOL_VERSION,
  encodeHostToSidecar,
  encodeSidecarToHost,
  parseHostToSidecar,
  parseSidecarToHost,
} from '../src/sidecar/protocol.js';

const fixturePath = join(import.meta.dirname, 'golden/sidecar-protocol.ndjson');
const schemaPath = join(import.meta.dirname, '../src/sidecar/protocol.schema.json');
const frames = readFileSync(fixturePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
const sidecarTags = new Set(['ready', 'snapshot', 'event', 'level', 'queue_state', 'fatal', 'auth_token_required']);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

test('TS protocol goldens decode and re-encode canonically byte-identical', () => {
  for (const frame of frames) {
    const parsed = sidecarTags.has(String(frame.t))
      ? parseSidecarToHost(frame)
      : parseHostToSidecar(frame);
    assert.ok(parsed, `fixture ${String(frame.t)} must decode`);
    const encoded = sidecarTags.has(String(frame.t))
      ? encodeSidecarToHost(parsed as Parameters<typeof encodeSidecarToHost>[0])
      : encodeHostToSidecar(parsed as Parameters<typeof encodeHostToSidecar>[0]);
    assert.equal(canonical(JSON.parse(encoded)), canonical(frame), String(frame.t));
  }
});

test('goldens cover every schema message tag and current hash-derived version', () => {
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
    definitions: Record<string, { properties?: { t?: { const?: string } } }>;
    'x-protocol-version': number;
  };
  const expected = new Set(Object.values(schema.definitions).map((definition) => definition.properties?.t?.const).filter(Boolean));
  assert.deepEqual(new Set(frames.map((frame) => frame.t)), expected);
  assert.equal(schema['x-protocol-version'], PROTOCOL_VERSION);
  assert.equal(frames.find((frame) => frame.t === 'ready')?.v, PROTOCOL_VERSION);
  assert.equal(frames.find((frame) => frame.t === 'hello')?.v, PROTOCOL_VERSION);
});
