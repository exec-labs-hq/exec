import assert from 'node:assert/strict';

import type { HarnessEvent, ItemUpsertEvent } from '../src/harness-host/protocol.js';
import { assertTaskLifecycleContract } from './integration/taskLifecycleContract.js';

interface RecordedEvent {
  readonly event: HarnessEvent;
}

export async function waitForCompletedTurn(events: readonly RecordedEvent[]): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (events.some(({ event }) => event.kind === 'turn' && event.status === 'completed')) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail('the V2 ACP turn did not settle');
}

export function assertExactV2Payload(
  events: readonly RecordedEvent[],
  expectedOutput: string,
): void {
  assertTaskLifecycleContract(events, { terminalStatus: 'completed' });
  const upserts = events
    .map(({ event }) => event)
    .filter((event): event is ItemUpsertEvent => event.kind === 'item_upsert');
  const message = upserts.find((event) => event.canonicalKey === 'message/message-v2');
  assert.deepEqual(message?.blocks[0]?.storage, {
    kind: 'inline_text',
    text: 'Exact answer',
  });
  const tool = upserts.find(
    (event) => event.canonicalKey === 'tool/tool-v2' && event.revision === 1,
  );
  assert.equal(tool?.normalizedStatus, 'succeeded');
  assert.deepEqual(tool?.blocks.map((block) => block.storage), [
    { kind: 'inline_json', value: { path: 'config.json', exact: true } },
    { kind: 'inline_json', value: { value: expectedOutput } },
  ]);
}
