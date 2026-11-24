import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import type { PendingHarnessDecision, SettledHarnessDecision } from '../../model/harness-decisions.js';
import { TranscriptItem } from '../TranscriptItem.js';

const mocks = vi.hoisted(() => ({
  onOpenAttachment: vi.fn(),
  onRespond: vi.fn(),
}));

vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessItemContentBlocks: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;

const item = (overrides: Partial<HarnessLedgerItem> = {}): HarnessLedgerItem => ({
  id: 'item_1',
  sequence: 1,
  source: 'user',
  kind: 'user_message',
  turnId: null,
  parentItemId: null,
  textContent: null,
  payloadJson: null,
  contentSha256: null,
  createdAt: 1,
  contentBlocks: [],
  contentBlocksTruncated: false,
  ...overrides,
});

async function render(
  value: HarnessLedgerItem,
  decision?: PendingHarnessDecision,
  settled?: SettledHarnessDecision,
): Promise<void> {
  await act(async () => {
    root.render(
      <TranscriptItem
        item={value}
        decision={decision}
        settled={settled}
        onOpenAttachment={mocks.onOpenAttachment}
        onRespond={mocks.onRespond}
      />,
    );
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.onOpenAttachment.mockResolvedValue(undefined);
  mocks.onRespond.mockResolvedValue(undefined);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('keeps attachment position and clean user copy at the view boundary', async () => {
  const value = item({
    textContent: 'Attached 2 files:\n/repo/src/app.ts\nPasted text.txt\n\nReview both attachments',
  });
  await render(value);

  expect(host.textContent).toContain('Review both attachments');
  const pastedAttachment = host.querySelector<HTMLButtonElement>('[aria-label="Open attachment Pasted text.txt"]');
  expect(pastedAttachment).not.toBeNull();
  await act(async () => {
    pastedAttachment?.click();
    await Promise.resolve();
  });
  expect(mocks.onOpenAttachment).toHaveBeenCalledWith(value, [
    { raw: '/repo/src/app.ts', name: 'app.ts', path: '/repo/src/app.ts', isPastedText: false },
    { raw: 'Pasted text.txt', name: 'Pasted text.txt', isPastedText: true },
  ], 1);
});

test('retains recovered, safe error, activity, approval, and question rendering', async () => {
  await render(item({
    kind: 'assistant_message',
    source: 'harness',
    textContent: 'Recovered response',
    recovered: true,
  }));
  expect(host.textContent).toContain('Recovered');
  expect(host.textContent).toContain('Recovered response');

  await render(item({ kind: 'error', source: 'host', payloadJson: 'not-json' }));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[data-thread-error]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('This coding task could not finish.');

  await render(item({
    kind: 'error',
    source: 'harness',
    payloadJson: JSON.stringify({
      kind: 'error',
      failure: {
        code: 'needs_sign_in',
        message: 'Your Kimi Code plan does not include access right now.',
        retryable: true,
      },
    }),
  }));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[data-thread-error]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('Your Kimi Code plan does not include access right now.');

  await render(item({
    kind: 'error',
    source: 'harness',
    payloadJson: JSON.stringify({
      kind: 'error',
      failure: { code: 'internal_error', message: 'IPC bridge rejected handshake', retryable: false },
    }),
  }));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[data-thread-error]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('This coding task could not finish.');
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).not.toContain('IPC bridge');

  await render(item({
    kind: 'activity',
    source: 'harness',
    payloadJson: JSON.stringify({ itemId: 'activity_1', label: 'Read', status: 'succeeded' }),
  }));
  // A row with nothing to reveal is plain text, not a dead disclosure control.
  expect(host.textContent).toContain('Read');
  expect(host.querySelector('button')).toBeNull();

  const approval = {
    kind: 'approval',
    itemId: 'decision_1',
    request: {
      kind: 'approval_request',
      nativeRequestId: 'request_1',
      title: 'Allow write',
      summary: 'Update the selected file.',
      options: [{ id: 'allow', label: 'Allow', allows: true }],
    },
  } as const satisfies PendingHarnessDecision;
  await render(item({ kind: 'approval_request', source: 'host' }), approval);
  expect(host.querySelector('[aria-label="Decision required"]')?.textContent).toContain('Allow write');
  const option = host.querySelector<HTMLButtonElement>('[role="radio"]');
  await act(async () => option?.click());
  const submit = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Continue');
  await act(async () => {
    submit?.click();
    await Promise.resolve();
  });
  expect(mocks.onRespond).toHaveBeenCalledWith('request_1', { decision: 'allow', allow: true });

  const question = {
    kind: 'question',
    itemId: 'decision_2',
    request: {
      kind: 'question',
      nativeRequestId: 'request_2',
      prompt: 'Which branch should I use?',
      choices: ['main'],
    },
  } as const satisfies PendingHarnessDecision;
  await render(item({ kind: 'question', source: 'host' }), question);
  expect(host.textContent).toContain('Which branch should I use?');
  expect(host.textContent).toContain('main');
});

test('an answered decision renders a durable receipt instead of vanishing', async () => {
  const settled = {
    kind: 'question',
    itemId: 'decision_2',
    prompt: 'Which branch should I use?',
    answer: 'main',
  } as const satisfies SettledHarnessDecision;

  await render(item({ id: 'decision_2', kind: 'question', source: 'host' }), undefined, settled);

  expect(host.textContent).toContain('Which branch should I use?');
  expect(host.textContent).toContain('main');
  // The interactive control must be gone: a settled decision is history, not an action.
  expect(host.querySelector('[role="radiogroup"]')).toBeNull();
});

test('a request with neither a pending nor a settled decision renders nothing', async () => {
  await render(item({ id: 'decision_3', kind: 'question', source: 'host' }));
  expect(host.textContent).toBe('');
});

test('a recorded decision keeps its answer visible and reveals complete request details on demand', async () => {
  await render(item({ kind: 'approval_request', source: 'host' }), undefined, {
    kind: 'approval', itemId: 'item_1', prompt: 'Run this command?',
    summary: 'python3 scripts/weather.py --output reports/forecast.json', answer: 'Deny',
  });

  const disclosure = host.querySelector('details');
  expect(disclosure).not.toBeNull();
  expect(disclosure?.open).toBe(false);
  expect(disclosure?.querySelector('summary')?.textContent).toContain('Deny');
  await act(async () => host.querySelector('summary')?.click());
  expect(disclosure?.open).toBe(true);
  expect(disclosure?.querySelector('pre')?.textContent).toBe('python3 scripts/weather.py --output reports/forecast.json');
});

test('a pending denial is explicit and only submits after confirmation', async () => {
  await render(item({ kind: 'approval_request', source: 'host' }), {
    kind: 'approval', itemId: 'item_1', request: {
      kind: 'approval_request', nativeRequestId: 'request_1', title: 'Run this command?', summary: 'npm run build',
      options: [{ id: 'allow', label: 'Allow once', allows: true }, { id: 'deny', label: 'Deny', allows: false }],
    },
  });
  const submit = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Continue')!;
  expect(submit.disabled).toBe(true);
  const deny = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes('Deny'))!;
  await act(async () => deny.click());
  expect(deny.getAttribute('aria-checked')).toBe('true');
  expect(mocks.onRespond).not.toHaveBeenCalled();
  await act(async () => submit.click());
  expect(mocks.onRespond).toHaveBeenCalledWith('request_1', { decision: 'deny', allow: false });
});

test('shows a message Exec wrote as quiet history, never as the person\'s bubble', async () => {
  const text = 'EXEC MESSAGE msg_1\nfrom: /root/reviewer';
  await render(item({ textContent: text, contentOrigin: 'system_generated' }));

  expect(host.querySelector('.bg-user-message')).toBeNull();
  const details = host.querySelector<HTMLDetailsElement>('[aria-label="Message from Exec"] details');
  expect(details?.open).toBe(false);
  expect(host.textContent).toContain('Message from Exec');
  expect(host.querySelector('pre')?.textContent).toBe(text);
});

test('keeps a person\'s own message as their bubble, with or without a recorded origin', async () => {
  for (const origin of [{}, { contentOrigin: 'human_provided' as const }]) {
    await render(item({ textContent: 'Fix the login bug', ...origin }));
    expect(host.querySelector('.bg-user-message')?.textContent).toBe('Fix the login bug');
    expect(host.querySelector('[aria-label="Message from Exec"]')).toBeNull();
  }
});
