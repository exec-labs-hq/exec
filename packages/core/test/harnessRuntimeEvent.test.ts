/**
 * Canonical runtime-event contract conformance.
 *
 * The legacy `HarnessEvent` remains the renderer-facing compatibility payload.
 * `HarnessRuntimeEvent` is the host-authored, durable-normalization record that
 * later runtime work consumes without trusting vendor-provided identity or time.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  CANONICAL_RUNTIME_EVENT_TYPES,
  createHarnessRuntimeEvent,
  MAX_RUNTIME_RAW_BYTES,
} from '../src/harness-host/runtimeEvent.js';
import { decodeHarnessHostFrame } from '../src/harness-host/codec.js';

const schemaUrl = new URL('../src/harness-host/protocol.schema.json', import.meta.url);

test('canonical runtime events are host-enriched and raw metadata is persistable only after redaction', () => {
  const event = createHarnessRuntimeEvent({
    eventId: 'native-event-1',
    harnessId: 'codex',
    threadId: 'thread-1',
    createdAt: 1_700_000_000_000,
    draft: {
      type: 'content.delta',
      itemId: 'item-1',
      payload: { deltaLength: 12 },
      raw: {
        source: 'vendor_notification',
        method: 'item/updated',
        metadata: {
          status: 'in_progress',
          accessToken: 'must-not-persist',
          content: 'must-not-persist',
          count: 2,
        },
      },
    },
  });

  assert.deepEqual(event, {
    v: 1,
    eventId: 'native-event-1',
    harnessId: 'codex',
    threadId: 'thread-1',
    itemId: 'item-1',
    createdAt: 1_700_000_000_000,
    type: 'content.delta',
    payload: { deltaLength: 12 },
    raw: {
      source: 'vendor_notification',
      method: 'item/updated',
      metadata: { count: 2, status: 'in_progress' },
      truncated: true,
    },
  });
  assert.ok(Buffer.byteLength(JSON.stringify(event.raw), 'utf8') <= MAX_RUNTIME_RAW_BYTES);
});

test('the generated Harness Host schema carries every canonical runtime type inside the envelope', async () => {
  const schema = JSON.parse(await readFile(schemaUrl, 'utf8')) as {
    definitions: Record<string, {
      anyOf?: Array<{ $ref?: string }>;
      enum?: string[];
      properties?: Record<string, { $ref?: string; const?: string }>;
    }>;
  };
  const runtime = schema.definitions.HarnessRuntimeEvent;
  assert.ok(runtime, 'HarnessRuntimeEvent must be generated into the wire schema');
  const typeDefinition = runtime.properties?.type?.$ref?.split('/').pop() ?? '';
  const types = new Set(schema.definitions[typeDefinition]?.enum);
  assert.deepEqual(types, new Set(CANONICAL_RUNTIME_EVENT_TYPES));
  assert.equal(
    schema.definitions.HarnessEventEnvelope?.properties?.runtime?.$ref,
    '#/definitions/HarnessRuntimeEvent',
  );
});

test('the TypeScript Harness Host seam rejects malformed canonical runtime envelopes', () => {
  const base = {
    v: 1,
    eventId: 'event-1',
    harnessId: 'codex',
    threadId: 'thread-1',
    createdAt: 1_700_000_000_000,
    type: 'turn.started',
    payload: { status: 'started' },
  };
  const malformed = [
    { ...base, v: 2 },
    { ...base, type: 'turn.unknown' },
    { ...base, threadId: '' },
    { ...base, createdAt: 'not-a-time' },
    { ...base, payload: { status: { nested: true } } },
    { ...base, unrecognised: 'not-schema-checked' },
    { ...base, raw: { source: 'vendor_notification', metadata: { state: { nested: true } } } },
    { ...base, raw: { source: 'vendor_notification', unrecognised: 'not-schema-checked' } },
    { ...base, raw: { source: 'vendor_notification', metadata: { status: 'x'.repeat(257) } } },
  ];

  for (const runtime of malformed) {
    const decoded = decodeHarnessHostFrame(JSON.stringify({
      t: 'event',
      envelope: {
        eventId: 'event-1',
        sessionId: 'conversation-1',
        sequence: 1,
        at: 1_700_000_000_000,
        runtime,
        event: { kind: 'phase_changed', phase: 'working' },
      },
    }));
    assert.equal(decoded.ok, false, `runtime ${JSON.stringify(runtime)} must be rejected`);
  }

  const valid = decodeHarnessHostFrame(JSON.stringify({
    t: 'event',
    envelope: {
      eventId: 'event-1',
      sessionId: 'conversation-1',
      sequence: 1,
      at: 1_700_000_000_000,
      runtime: base,
      event: { kind: 'phase_changed', phase: 'working' },
    },
  }));
  assert.equal(valid.ok, true);
});

test('the TypeScript Harness Host seam accepts a complete canonical sub-agent task event', () => {
  const decoded = decodeHarnessHostFrame(JSON.stringify({
    t: 'event',
    envelope: {
      eventId: 'task-event-1',
      sessionId: 'conversation-1',
      sequence: 1,
      at: 1_700_000_000_000,
      execTurnId: 'turn-1',
      runtime: {
        v: 1,
        eventId: 'task-event-1',
        harnessId: 'codex',
        threadId: 'thread-1',
        turnId: 'turn-1',
        createdAt: 1_700_000_000_000,
        type: 'task.started',
        payload: {
          taskId: 'child-thread-1',
          spawnTurnId: 'turn-1',
          taskLabel: 'Implementer',
          taskRole: 'implementation',
          taskStatus: 'working',
        },
      },
      event: { kind: 'phase_changed', phase: 'working' },
    },
  }));

  assert.equal(decoded.ok, true);
});
