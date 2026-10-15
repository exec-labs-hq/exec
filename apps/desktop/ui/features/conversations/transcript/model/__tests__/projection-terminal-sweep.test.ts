import { describe, expect, it } from 'vitest';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { buildHarnessTranscript } from '../harness-transcript/projection.js';
import type { HarnessTranscriptTurn } from '../harness-transcript/contracts.js';

function item(partial: Partial<HarnessLedgerItem> & Pick<HarnessLedgerItem, 'id' | 'sequence' | 'kind'>): HarnessLedgerItem {
  return {
    source: 'harness',
    turnId: 'turn-1',
    parentItemId: null,
    textContent: null,
    payloadJson: null,
    contentSha256: null,
    createdAt: 0,
    contentBlocks: [],
    contentBlocksTruncated: false,
    ...partial,
  };
}

function firstActivityStatus(entry: ReturnType<typeof buildHarnessTranscript>[number]): string {
  if (entry.kind !== 'turn') throw new Error('expected turn');
  const turn: HarnessTranscriptTurn = entry;
  const run = turn.rows.find((row) => row.kind === 'activity_run');
  if (!run || run.kind !== 'activity_run') throw new Error('no activity run');
  const activity = run.activities[0];
  if (!activity) throw new Error('no activity');
  return activity.status;
}

describe('a terminal turn never renders a working activity', () => {
  const working = item({
    id: 'a1',
    sequence: 2,
    kind: 'activity',
    payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'a1', label: 'Spawned sub-agent', status: 'working' }),
  });

  it('coerces a stuck activity to failed when the turn failed', () => {
    const turnTerminal = item({
      id: 't1',
      sequence: 3,
      kind: 'state',
      payloadJson: JSON.stringify({ kind: 'turn', status: 'failed' }),
    });
    const [entry] = buildHarnessTranscript([working, turnTerminal]);
    if (!entry) throw new Error('expected entry');
    expect(firstActivityStatus(entry)).toBe('failed');
  });

  it('stops a stuck activity without marking it failed when the turn was interrupted', () => {
    const turnTerminal = item({
      id: 't1',
      sequence: 3,
      kind: 'state',
      payloadJson: JSON.stringify({ kind: 'turn', status: 'interrupted' }),
    });
    const [entry] = buildHarnessTranscript([working, turnTerminal]);
    if (!entry) throw new Error('expected entry');
    expect(firstActivityStatus(entry)).toBe('cancelled');
  });

  it('leaves a working activity untouched while the turn is still open', () => {
    const [entry] = buildHarnessTranscript([working]);
    if (!entry) throw new Error('expected entry');
    expect(firstActivityStatus(entry)).toBe('working');
  });
});
