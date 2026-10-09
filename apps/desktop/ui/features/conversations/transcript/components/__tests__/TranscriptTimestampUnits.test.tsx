import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import { AssistantMessageFooter } from '../AssistantMessageFooter.js';
import { TranscriptTurn } from '../TranscriptTurn.js';

vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({ getHarnessItemContentBlocks: vi.fn() }));

// Recorded Unix seconds from the isolated October 8 native QA conversation.
const userAt = 1791475863;
const assistantAt = 1791475918;
const completedAt = 1791475967;
const item = (kind: 'user_message' | 'assistant_message', createdAt: number): HarnessLedgerItem => ({
  id: kind, sequence: kind === 'user_message' ? 1 : 2, source: kind === 'user_message' ? 'user' : 'harness',
  kind, turnId: 'turn', parentItemId: null, textContent: 'QA response', payloadJson: null,
  contentSha256: null, createdAt, contentBlocks: [], contentBlocksTruncated: false,
});
const projection: HarnessLedgerTurn = {
  id: 'turn', userItemId: 'user_message', ordinal: 1, lifecycleState: 'terminal',
  terminalState: 'completed', terminalAssistantContract: 'required', outputDisposition: 'present',
  integrityState: null, integrityCode: null, integrityCategory: null, integrityEventId: null,
  integrityDetail: null, settledAt: completedAt, completedAt,
};
function renderTiming(turnProjection: HarnessLedgerTurn | undefined): string {
  const assistant = item('assistant_message', assistantAt);
  return renderToStaticMarkup(createElement(TranscriptTurn, {
    turn: { kind: 'turn', id: 'turn', userItem: item('user_message', userAt),
      rows: [{ kind: 'item', item: assistant }], projection: turnProjection },
    incompleteTurns: new Set<string>(), completionSummary: null, latestCompletedTurn: null,
    conversationId: 'qa-conversation', worktreePath: '/qa', decisionsByItemId: new Map(),
    settledByItemId: new Map(), onOpenAttachment: async () => undefined, onRespond: async () => undefined,
  }));
}
it('renders the persisted October 8 assistant timestamp rather than January 1970', () => {
  const expected = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit' }).format(new Date('2026-10-08T16:11:58Z'));
  const markup = renderToStaticMarkup(createElement(AssistantMessageFooter, {
    content: 'QA response', createdAt: assistantAt,
  }));
  expect(markup).toContain(expected);
});
it('uses the terminal projection seconds for the complete turn duration', () => {
  expect(renderTiming(projection)).toContain('1m 44s');
  expect(renderTiming({ ...projection, completedAt: null })).toContain('1m 44s');
});
it('falls back to persisted assistant seconds when terminal timestamps are absent', () => {
  expect(renderTiming({ ...projection, completedAt: null, settledAt: null })).toContain('55s');
});
