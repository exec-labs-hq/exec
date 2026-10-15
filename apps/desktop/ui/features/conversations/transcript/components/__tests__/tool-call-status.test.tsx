import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { buildHarnessTranscript, parseHarnessActivity } from '../../model/harness-transcript/public.js';
import { THREAD_ACTIVITY_STATUS, type ThreadActivityStatus } from '../../model/thread-primitives.js';
import { ToolCallRow } from '../ToolCallRow.js';
import { ThreadActivityTrace } from '../ThreadActivityTrace.js';

const block = (overrides: Partial<HarnessContentBlock> = {}): HarnessContentBlock => ({
  id: 'output', blockKey: 'output', ordinal: 1, contentModelVersion: 1,
  semanticType: 'tool.output', relation: 'result', label: null, mediaType: 'text/plain',
  revision: 1, storage: { kind: 'inline_text', text: 'Saved output' }, metadata: null,
  complete: true, contentSha256: null, byteCount: 12, ...overrides,
});

const activity = (status: string): HarnessLedgerItem => ({
  id: 'command', sequence: 1, source: 'harness', kind: 'activity', turnId: 'turn',
  parentItemId: null, textContent: null, contentSha256: null, createdAt: 1,
  payloadJson: JSON.stringify({ itemId: 'command', label: 'Ran cat request.md contract.md plan.md', status }),
  contentBlocks: [block()], contentBlocksTruncated: false,
});

function render(status: ThreadActivityStatus, blocks: readonly HarnessContentBlock[] = [block()]): HTMLDivElement {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(createElement(ToolCallRow, {
    label: 'Ran a command', chip: null, status, blocks, onOpenOutput: () => {},
  }));
  return host;
}

test.each(['working', 'completed', 'waiting', 'needs_attention'] as const)(
  '%s activity uses the file icon without failure treatment', (status) => {
    const host = render(status);
    expect(host.querySelector('.lucide-file-text')).not.toBeNull();
    expect(host.querySelector('.bg-destructive')).toBeNull();
    expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('.text-destructive')).toBeNull();
    expect(THREAD_ACTIVITY_STATUS[status].tone).toBe('bg-primary');
  },
);

test('a persisted cancellation is stopped, never rendered as a failed tool call', () => {
  const parsed = parseHarnessActivity(activity('cancelled'));
  expect(parsed?.status).toBe('cancelled');
  if (!parsed) throw new Error('missing activity');
  const host = render(parsed.status);
  expect(host.querySelector('.lucide-file-text')).not.toBeNull();
  expect(host.querySelector('.bg-destructive')).toBeNull();
  expect(host.querySelector('.text-destructive')).toBeNull();
  expect(host.textContent).toContain('Stopped');
  expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
});

test('a stopped activity trace uses the same non-error color and readable outcome', () => {
  const markup = renderToStaticMarkup(createElement(ThreadActivityTrace, {
    entries: [{ id: 'command', label: 'Ran a command', status: 'cancelled' }],
  }));
  expect(markup).toContain('bg-primary');
  expect(markup).not.toContain('bg-destructive');
  expect(markup).toContain('Stopped');
});

test('a failed activity trace has a direct outcome instead of generic failure copy', () => {
  const markup = renderToStaticMarkup(createElement(ThreadActivityTrace, {
    entries: [{ id: 'command', label: 'Ran a command', status: 'failed' }],
  }));
  expect(markup).toContain('Failed');
  expect(markup).not.toContain('Could not finish');
});

test('unrecognized activity status stays working without claiming success or failure', () => {
  expect(parseHarnessActivity(activity('future_status'))?.status).toBe('working');
});

test('a completed tool remains file icon even if exit metadata is inconsistent', () => {
  const host = render('completed', [block({ semanticType: 'tool.exit',
    storage: { kind: 'inline_json', value: { exitCode: 1 } } })]);
  expect(host.querySelector('.lucide-file-text')).not.toBeNull();
  expect(host.querySelector('button')?.textContent).not.toContain('Exit code');
  expect(host.querySelector('.text-destructive')).toBeNull();
});

test.each(['interrupted', 'cancelled'])(
  'a %s turn stops unfinished tools while preserving observed successes and failures', (status) => {
    const terminal: HarnessLedgerItem = {
      ...activity('working'), id: 'terminal', sequence: 4, kind: 'state',
      payloadJson: JSON.stringify({ kind: 'turn', status }),
    };
    const [turn] = buildHarnessTranscript([
      activity('working'),
      { ...activity('succeeded'), id: 'success', sequence: 2, payloadJson: JSON.stringify({ itemId: 'success', status: 'succeeded' }) },
      { ...activity('failed'), id: 'failure', sequence: 3, payloadJson: JSON.stringify({ itemId: 'failure', status: 'failed' }) },
      terminal,
    ]);
    if (turn?.kind !== 'turn' || turn.rows[0]?.kind !== 'activity_run') throw new Error('missing activity run');
    expect(turn.rows[0].activities.map((entry) => entry.status)).toEqual(['cancelled', 'completed', 'failed']);
  },
);

test('the reported partial cat failure exposes its recorded exit code and details at front', () => {
  // The real session printed two files and a missing-file error on line five.
  const output = block({ storage: { kind: 'inline_text', text: [
    '<!-- exec-planning-request:v1 -->', '# Planning request', '', 'Create a canvas.',
    'cat: contract.md: No such file or directory', '---', '# Plan',
    ...Array.from({ length: 46 }, () => 'Plan content'),
  ].join('\n') } });
  const exit = block({ id: 'exit', blockKey: 'exit', ordinal: 2, semanticType: 'tool.exit',
    mediaType: 'application/json', storage: { kind: 'inline_json', value: { exitCode: 1 } } });
  const parsed = parseHarnessActivity(activity('failed'));
  if (!parsed) throw new Error('missing activity');
  const host = render(parsed.status, [output, exit]);
  expect(host.querySelector('.lucide-file-text')).toBeNull();
  expect(host.querySelector('[aria-label="View error details (Exit code 1)"]')).not.toBeNull();
  expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
  expect(host.textContent).toContain('Show all 53 lines');
});

test.each([null, 0, '1', 1.5, Number.MAX_SAFE_INTEGER + 1])(
  'a failed tool with an invalid or zero exit value (%s) does not invent an exit code', (exitCode) => {
    const host = render('failed', [block({ semanticType: 'tool.exit',
      storage: { kind: 'inline_json', value: { exitCode } } })]);
    expect(host.querySelector('[aria-label="View error details"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Could not finish');
    expect(host.querySelector('[aria-label*="Exit code"]')).toBeNull();
  },
);

test('an incomplete exit block does not claim a final exit code', () => {
  const host = render('failed', [block({ semanticType: 'tool.exit', complete: false,
    storage: { kind: 'inline_json', value: { exitCode: 1 } } })]);
  expect(host.querySelector('[aria-label="View error details"]')).not.toBeNull();
});

test('command arguments remain neutral when only the result failed', () => {
  const host = render('failed', [block({ id: 'input', ordinal: 0, semanticType: 'tool.input.command',
    mediaType: 'application/json', storage: { kind: 'inline_json', value: 'cat request.md contract.md plan.md' } }), block()]);
  const lines = host.querySelectorAll('[data-tool-payload-code="true"]');
  expect(lines[0]?.querySelector('.text-destructive')).toBeNull();
  expect(lines[1]?.querySelector('.text-destructive')).not.toBeNull();
});

test('an arriving failure opens once and respects a subsequent manual collapse', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const show = (status: ThreadActivityStatus) => act(async () => {
    root.render(createElement(ToolCallRow, { label: 'Ran a command', chip: null, status, blocks: [block()] }));
  });
  try {
    await show('working');
    expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    await show('failed');
    expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
    const output = [...host.querySelectorAll('button[aria-expanded]')].find((button) => button.textContent === 'Output');
    expect(output?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => (output as HTMLButtonElement).click());
    await act(async () => host.querySelector('button')?.click());
    await show('failed');
    expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    expect(output?.getAttribute('aria-expanded')).toBe('false');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
