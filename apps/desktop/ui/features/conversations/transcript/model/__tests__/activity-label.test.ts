import { describe, expect, it } from 'vitest';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { parseHarnessActivity } from '../harness-transcript/projection.js';

function activity(payload: Record<string, unknown> | null): HarnessLedgerItem {
  return {
    id: 'a1',
    sequence: 2,
    kind: 'activity',
    source: 'harness',
    turnId: 'turn-1',
    parentItemId: null,
    textContent: null,
    payloadJson: payload === null ? null : JSON.stringify({ kind: 'item_upsert', itemId: 'a1', status: 'succeeded', ...payload }),
    contentSha256: null,
    createdAt: 0,
    contentBlocks: [],
    contentBlocksTruncated: false,
  };
}

describe('a tool row always has a name a person can read', () => {
  it('keeps a real label', () => {
    expect(parseHarnessActivity(activity({ label: 'Called memory_retrieve', semanticType: 'tool.mcp' }))?.label)
      .toBe('Called memory_retrieve');
  });

  // OpenCode MCP calls were stored with label "" before blank labels were refused.
  // Those rows are durable history, so the reader must name them too.
  it.each([
    ['empty', ''],
    ['spaces', '   '],
    ['null', null],
    ['absent', undefined],
  ])('names a tool item whose stored label is %s', (_case, label) => {
    expect(parseHarnessActivity(activity({ label, semanticType: 'tool.call' }))?.label).toBe('Tool call');
  });

  it('does not call a finished row "Working" when it has no label', () => {
    expect(parseHarnessActivity(activity({ semanticType: 'opencode.content' }))?.label).toBe('Activity');
    expect(parseHarnessActivity(activity(null))?.label).toBe('Activity');
  });
});
