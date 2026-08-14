/**
 * Harness Host protocol contract tests.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T2).
 *
 * The golden fixture is shared with Rust
 * (`harness_host::protocol::tests::every_golden_inbound_frame_decodes_in_rust_too`),
 * so both implementations are checked against the same bytes. A contract that
 * only one side tests is a contract only one side keeps.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  HARNESS_EVENT_KINDS,
  HARNESS_PROTOCOL_VERSION,
  HARNESS_REQUEST_OPS,
  HARNESS_RESPONSE_OPS,
  decodeHarnessHostFrame,
  decodeHostFrame,
  encodeFrame,
  host,
} from '../src/harness-host/codec.js';

const fixturePath = join(import.meta.dirname, 'golden/harness-protocol.ndjson');
const schemaPath = join(import.meta.dirname, '../src/harness-host/protocol.schema.json');

const lines = readFileSync(fixturePath, 'utf8').trim().split('\n');
const OUTBOUND = new Set(['hello', 'shutdown', 'request', 'content_response']);

interface Schema {
  definitions: Record<
    string,
    {
      anyOf?: Array<{ $ref?: string }>;
      properties?: Record<string, { const?: string }>;
    }
  >;
  'x-protocol-version': number;
}

const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as Schema;

function unionDiscriminants(unionName: string, field: string): Set<string> {
  const members = schema.definitions[unionName]?.anyOf ?? [];
  assert.ok(members.length > 0, `${unionName} must be an anyOf union`);
  return new Set(
    members.map((member) => {
      const name = member.$ref?.split('/').pop() ?? '';
      const value = schema.definitions[name]?.properties?.[field]?.const;
      assert.ok(value, `${name}.${field} must be a const discriminant`);
      return value;
    }),
  );
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

test('every golden frame decodes and re-encodes byte-identically', () => {
  for (const line of lines) {
    const raw = JSON.parse(line) as Record<string, unknown>;
    const decoded = OUTBOUND.has(String(raw.t))
      ? decodeHostFrame(line)
      : decodeHarnessHostFrame(line);
    assert.ok(decoded.ok, `fixture ${String(raw.t)} must decode: ${line.slice(0, 80)}`);
    assert.equal(canonical(JSON.parse(encodeFrame(decoded.frame))), canonical(raw), String(raw.t));
  }
});

test('goldens cover every frame type, request op, response op, and event kind', () => {
  const frames = lines.map((line) => JSON.parse(line) as Record<string, unknown>);

  const coveredFrames = new Set(frames.map((frame) => String(frame.t)));
  assert.deepEqual(
    coveredFrames,
    new Set([
      ...unionDiscriminants('HostToHarnessHost', 't'),
      ...unionDiscriminants('HarnessHostToHost', 't'),
    ]),
    'a frame type with no fixture is an untested wire shape',
  );

  const coveredRequestOps = new Set(
    frames
      .filter((frame) => frame.t === 'request')
      .map((frame) => String((frame.payload as Record<string, unknown>).op)),
  );
  assert.deepEqual(coveredRequestOps, unionDiscriminants('HarnessRequest', 'op'));

  const coveredResponseOps = new Set(
    frames
      .filter((frame) => frame.t === 'response' && frame.payload)
      .map((frame) => String((frame.payload as Record<string, unknown>).op)),
  );
  assert.deepEqual(coveredResponseOps, unionDiscriminants('HarnessResponse', 'op'));

  const coveredEventKinds = new Set(
    frames
      .filter((frame) => frame.t === 'event')
      .map((frame) => {
        const envelope = frame.envelope as Record<string, unknown>;
        return String((envelope.event as Record<string, unknown>).kind);
      }),
  );
  assert.deepEqual(coveredEventKinds, unionDiscriminants('HarnessEvent', 'kind'));
});

test("the codec's discriminant lists match the generated schema", () => {
  assert.deepEqual(new Set(HARNESS_REQUEST_OPS), unionDiscriminants('HarnessRequest', 'op'));
  assert.deepEqual(new Set(HARNESS_RESPONSE_OPS), unionDiscriminants('HarnessResponse', 'op'));
  assert.deepEqual(new Set(HARNESS_EVENT_KINDS), unionDiscriminants('HarnessEvent', 'kind'));
});

test('the fixture pins the current hash-derived protocol version', () => {
  const frames = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(schema['x-protocol-version'], HARNESS_PROTOCOL_VERSION);
  assert.equal(frames.find((frame) => frame.t === 'hello')?.v, HARNESS_PROTOCOL_VERSION);
  assert.equal(frames.find((frame) => frame.t === 'ready')?.v, HARNESS_PROTOCOL_VERSION);
});

test('an unknown frame type, op, or event kind is rejected rather than coerced', () => {
  const unknownFrame = decodeHostFrame('{"t":"telepathy","v":1}');
  assert.equal(unknownFrame.ok, false);
  if (!unknownFrame.ok) {
    assert.deepEqual(unknownFrame.error, {
      reason: 'unknown_discriminant',
      field: 'frame type',
      value: 'telepathy',
    });
  }

  const unknownOp = decodeHostFrame(
    '{"t":"request","id":"1","payload":{"op":"session.hypnotise"}}',
  );
  assert.equal(unknownOp.ok, false);
  if (!unknownOp.ok) {
    assert.equal(unknownOp.error.reason, 'unknown_discriminant');
  }

  const unknownKind = decodeHarnessHostFrame(
    '{"t":"event","envelope":{"eventId":"e","sessionId":null,"sequence":1,"at":1,"event":{"kind":"telepathy"}}}',
  );
  assert.equal(unknownKind.ok, false);
  if (!unknownKind.ok) {
    assert.equal(unknownKind.error.reason, 'unknown_discriminant');
  }
});

test('a request missing a field the router dereferences is rejected', () => {
  // `worktreePath` is the one that matters most: the Harness Host must never
  // invent a working directory for a coding agent.
  const noWorktree = decodeHostFrame(
    '{"t":"request","id":"1","payload":{"op":"session.create","sessionId":"c1","threadId":"t1","harnessId":"codex"}}',
  );
  assert.equal(noWorktree.ok, false);
  if (!noWorktree.ok) {
    assert.equal(noWorktree.error.reason, 'invalid');
    assert.match(JSON.stringify(noWorktree.error), /worktreePath/);
  }

  const emptyText = decodeHostFrame(
    '{"t":"request","id":"1","payload":{"op":"session.send","sessionId":"c1","text":""}}',
  );
  assert.equal(emptyText.ok, false, 'an empty task is never what the user meant');

  const missingResponse = decodeHostFrame(
    '{"t":"request","id":"1","payload":{"op":"session.respond","sessionId":"c1","nativeRequestId":"approval-1"}}',
  );
  assert.equal(
    missingResponse.ok,
    false,
    'an approval response must have an adapter-safe object payload',
  );

  const arrayResponse = decodeHostFrame(
    '{"t":"request","id":"1","payload":{"op":"session.respond","sessionId":"c1","nativeRequestId":"approval-1","response":[]}}',
  );
  assert.equal(
    arrayResponse.ok,
    false,
    'an approval response must not coerce an array into an adapter payload',
  );
});

test('malformed, non-object, and oversize lines are rejected without throwing', () => {
  assert.equal(decodeHostFrame('not json').ok, false);
  assert.equal(decodeHostFrame('[1,2,3]').ok, false);
  assert.equal(decodeHostFrame('{"v":1}').ok, false);

  const oversize = `{"t":"request","id":"1","payload":{"op":"session.send","sessionId":"c1","text":"${'x'.repeat(600_000)}"}}`;
  const rejected = decodeHostFrame(oversize);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.error.reason, 'too_large');
});

test('a frame never serialises to more than one NDJSON line', () => {
  const withNewlines = host.request('req-1', {
    op: 'session.send',
    sessionId: 'conversation-1',
    execTurnId: 'turn-1',
    text: 'line one\nline two',
  });

  const encoded = encodeFrame(withNewlines);

  assert.ok(!encoded.includes('\n'), 'a literal newline in text must be JSON-escaped');
  const decoded = decodeHostFrame(encoded);
  assert.equal(decoded.ok, true);
  if (decoded.ok && decoded.frame.t === 'request' && decoded.frame.payload.op === 'session.send') {
    assert.equal(
      decoded.frame.payload.text,
      'line one\nline two',
      'the exact user text must survive the seam byte for byte',
    );
  }
});
