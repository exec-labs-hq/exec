import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessTranscriptTurn } from '../../model/harness-transcript/public.js';
import { TranscriptTurn } from '../TranscriptTurn.js';

vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessItemContentBlocks: vi.fn(),
}));

const item = (overrides: Partial<HarnessLedgerItem> = {}): HarnessLedgerItem => ({
  id: 'item_1',
  sequence: 1,
  source: 'harness',
  kind: 'assistant_message',
  turnId: 'turn_1',
  parentItemId: null,
  textContent: 'Saved response',
  payloadJson: null,
  contentSha256: null,
  createdAt: 1,
  contentBlocks: [],
  contentBlocksTruncated: false,
  ...overrides,
});

const projection = (overrides: Partial<HarnessLedgerTurn> = {}): HarnessLedgerTurn => ({
  id: 'turn_1',
  userItemId: 'user_1',
  ordinal: 1,
  lifecycleState: null,
  terminalState: null,
  terminalAssistantContract: null,
  outputDisposition: null,
  integrityState: null,
  integrityCode: null,
  integrityCategory: null,
  integrityEventId: null,
  integrityDetail: null,
  settledAt: null,
  completedAt: null,
  ...overrides,
});

function render(
  turn: HarnessTranscriptTurn,
  overrides: Partial<ComponentProps<typeof TranscriptTurn>> = {},
): string {
  return renderToStaticMarkup(createElement(TranscriptTurn, {
    turn,
    incompleteTurns: new Set<string>(),
    completionSummary: null,
    latestCompletedTurn: null,
    conversationId: 'conversation_1',
    worktreePath: '/repo',
    decisionsByItemId: new Map(),
    settledByItemId: new Map(),
    onOpenAttachment: async () => undefined,
    onRespond: async () => undefined,
    ...overrides,
  }));
}

test('preserves user, row, activity, and task-delimiter order', () => {
  const markup = render({
    kind: 'turn',
    id: 'turn_1',
    userItem: item({ id: 'user_1', source: 'user', kind: 'user_message', textContent: 'Inspect this' }),
    rows: [
      { kind: 'item', item: item({ id: 'assistant_1', textContent: 'I will inspect it.' }) },
      {
        kind: 'activity_run',
        items: [item({
          id: 'activity_1',
          kind: 'activity',
          payloadJson: JSON.stringify({ itemId: 'activity_1', label: 'Read', detail: 'src/app.ts', status: 'succeeded' }),
        })],
        activities: [{ id: 'activity_1', label: 'Read', detail: 'src/app.ts', status: 'completed' }],
      },
    ],
  }, {
    trailingMarkers: [{ execTaskId: 'task_1', title: 'Inspect code', afterEntryKey: 'turn_1' }],
  });

  expect(markup.indexOf('Inspect this')).toBeLessThan(markup.indexOf('I will inspect it.'));
  expect(markup.indexOf('I will inspect it.')).toBeLessThan(markup.indexOf('Read'));
  expect(markup.indexOf('Read')).toBeLessThan(markup.indexOf('Start of task_1 Inspect code'));
  expect(markup).toContain('aria-label="Coding task"');
});

test('places the bulk icon after the user prompt and before the first assistant message', () => {
  const block: HarnessContentBlock = {
    id: 'output', blockKey: 'output', ordinal: 0, contentModelVersion: 1,
    semanticType: 'tool.output', relation: 'result', label: null, mediaType: 'text/plain',
    revision: 1, storage: { kind: 'inline_text', text: 'Saved output' }, metadata: null,
    complete: true, contentSha256: null, byteCount: 12,
  };
  const markup = render({ kind: 'turn', id: 'turn_1',
    userItem: item({ kind: 'user_message', source: 'user', textContent: 'Inspect this' }),
    rows: [
      { kind: 'item', item: item({ textContent: 'I will inspect it.' }) },
      { kind: 'activity_run', items: [item({ kind: 'activity', contentBlocks: [block] })],
        activities: [{ id: 'tool', label: 'Read', status: 'completed' }] },
    ],
  });
  expect(markup.indexOf('Inspect this')).toBeLessThan(markup.indexOf('Copy all response'));
  expect(markup.indexOf('Copy all response')).toBeLessThan(markup.indexOf('Expand all tool calls'));
  expect(markup.indexOf('Expand all tool calls')).toBeLessThan(markup.indexOf('I will inspect it.'));
  expect(markup.match(/aria-label="Copy all response"/g)).toHaveLength(1);
  expect(markup.match(/aria-label="Expand all tool calls"/g)).toHaveLength(1);
  expect(markup).not.toContain('Development');
});

test('keeps lifecycle, materialized, and legacy outcome copy distinct', () => {
  const finalizing = render({
    kind: 'turn', id: 'turn_1', rows: [],
    projection: projection({ lifecycleState: 'finalizing', terminalState: 'completed', outputDisposition: 'present' }),
  });
  expect(finalizing).toContain('Saving the latest response');
  expect(finalizing).not.toContain('Task completed');

  const catchingUp = render({
    kind: 'turn', id: 'turn_1', rows: [],
    projection: projection({
      lifecycleState: 'catching_up',
      terminalState: 'failed',
      outputDisposition: 'partial',
    }),
  });
  expect(catchingUp).not.toContain('Catching up on recent activity');
  expect(catchingUp).toContain('Task could not finish');
  expect(catchingUp).toContain('Some saved output is incomplete.');

  const materialized = render({
    kind: 'turn', id: 'turn_1', rows: [],
    projection: projection({ terminalState: 'completed', outputDisposition: 'partial' }),
  });
  expect(materialized).toContain('Task finished, but some saved output is incomplete.');

  const legacy = render({ kind: 'turn', id: 'turn_1', status: 'failed', rows: [] });
  expect(legacy).toContain('Task could not finish');
  expect(legacy).toContain('text-danger');
});

test('watchdog stops saving indicator and reveals materialized outcome after timeout', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  const turn: HarnessTranscriptTurn = {
    kind: 'turn',
    id: 'turn_1',
    rows: [],
    projection: projection({ lifecycleState: 'finalizing', terminalState: 'completed', outputDisposition: 'present' }),
  };

  await act(async () => {
    root.render(createElement(TranscriptTurn, {
      turn,
      incompleteTurns: new Set<string>(),
      completionSummary: null,
      latestCompletedTurn: null,
      conversationId: 'conversation_1',
      worktreePath: '/repo',
      decisionsByItemId: new Map(),
      settledByItemId: new Map(),
      onOpenAttachment: async () => undefined,
      onRespond: async () => undefined,
    }));
  });

  expect(host.textContent).toContain('Saving the latest response');
  expect(host.textContent).not.toContain('Task completed');

  // Advance timers past 4000ms watchdog
  await act(async () => {
    vi.advanceTimersByTime(4000);
  });

  expect(host.textContent).not.toContain('Saving the latest response');
  expect(host.textContent).toContain('Task completed');

  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
});

test('renders continuation footer only on the last assistant message of a settled turn', () => {
  const turnUnsettled: HarnessTranscriptTurn = {
    kind: 'turn',
    id: 'turn_1',
    userItem: item({ id: 'user_1', kind: 'user_message', textContent: 'Do task' }),
    rows: [
      { kind: 'item', item: item({ id: 'asst_1', kind: 'assistant_message', textContent: 'Working on it...' }) },
    ],
    status: 'working',
    projection: projection({ lifecycleState: 'catching_up' }),
  };

  const htmlUnsettled = render(turnUnsettled, {
    onForkToManaged: () => undefined,
    onForkToTerminal: () => undefined,
  });
  expect(htmlUnsettled).not.toContain('Continue with agent');

  const turnSettledMulti: HarnessTranscriptTurn = {
    kind: 'turn',
    id: 'turn_2',
    userItem: item({ id: 'user_2', kind: 'user_message', textContent: 'Do task' }),
    rows: [
      { kind: 'item', item: item({ id: 'asst_1', kind: 'assistant_message', textContent: 'First message' }) },
      { kind: 'item', item: item({ id: 'asst_2', kind: 'assistant_message', textContent: 'Final message' }) },
    ],
    status: 'completed',
    projection: projection({ terminalState: 'completed', completedAt: 1000 }),
  };

  const htmlSettled = render(turnSettledMulti, {
    onForkToManaged: () => undefined,
    onForkToTerminal: () => undefined,
  });
  const matches = htmlSettled.match(/aria-label="Continue with agent"/g);
  expect(matches).toHaveLength(1);
});
