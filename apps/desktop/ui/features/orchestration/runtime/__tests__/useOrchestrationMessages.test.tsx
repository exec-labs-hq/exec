import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { MessagesQuery } from '../../api/messages.js';
import { isOpenQuestion, type OrchestrationMessage } from '../../model/message.js';
import { useOrchestrationMessages } from '../useOrchestrationMessages.js';

const mocks = vi.hoisted(() => ({ list: vi.fn(), on: vi.fn() }));
vi.mock('../../api/messages.js', () => ({ orchestrationMessagesList: mocks.list }));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: mocks.on }));

const message = (runSeq: number, over: Partial<OrchestrationMessage> = {}): OrchestrationMessage => ({
  messageId: `m${runSeq}`, runId: 'r1', runSeq, fromKind: 'agent', fromWorkerId: 'w1', fromPath: '/root/worker',
  toWorkerId: 'w0', toPath: '/root', relation: 'child', kind: 'question', authority: 'advisory', reMessageId: null,
  interrupt: false, text: `Question ${runSeq}`, resolvedAtMs: null, createdAtMs: runSeq,
  deliveredAtMs: null, promptKind: 'composer', ...over,
});

let host: HTMLDivElement;
let root: Root;
let ledger: OrchestrationMessage[];
let latest: ReturnType<typeof useOrchestrationMessages>;
let listeners: Map<string, (payload: { threadId: string }) => void>;

function Harness(): React.JSX.Element {
  latest = useOrchestrationMessages('r1', 't1', { workerId: 'w1', questionsOnly: true });
  return (
    <ul>
      {latest.messages.map((held) => (
        <li key={held.messageId}>
          {isOpenQuestion(held) ? <button>{held.promptKind === 'permission' ? 'Approve' : 'Answer'}</button> : 'Answered'}
        </li>
      ))}
    </ul>
  );
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  ledger = [];
  listeners = new Map();
  mocks.on.mockImplementation((name: string, listener: (payload: { threadId: string }) => void) => {
    listeners.set(name, listener);
    return Promise.resolve(() => listeners.delete(name));
  });
  mocks.list.mockImplementation(async (query: MessagesQuery) => {
    const rows = ledger.filter((row) => row.runSeq > (query.afterSeq ?? 0)
      && (!query.workerId || row.fromWorkerId === query.workerId || row.toWorkerId === query.workerId)
      && (!query.questionsOnly || row.kind === 'question'));
    return { messages: rows.slice(0, 100), hasMore: rows.length > 100 };
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test.each([
  ['parent', 'composer', 'Answer'],
  ['user', 'permission', 'Approve'],
] as const)('a %s answer closes the loaded %s question without showing non-questions', async (actor, promptKind, control) => {
  ledger.push(message(1, { promptKind }));
  await act(async () => root.render(<Harness />));
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === control)).toBe(true);

  // Unrelated traffic exceeds the view bound and spans several native pages.
  ledger.push(...Array.from({ length: 550 }, (_, i) => message(i + 2, { kind: 'status', text: 'working' })));
  ledger.push(message(552, {
    kind: 'answer', reMessageId: 'm1', fromKind: actor === 'user' ? 'user' : 'agent',
    fromWorkerId: actor === 'user' ? null : 'w0', toWorkerId: 'w1', relation: actor,
    text: 'Approved elsewhere',
  }));
  await act(async () => listeners.get('exec://orchestration-message')!({ threadId: 't1' }));

  expect(latest.messages).toHaveLength(1);
  expect(latest.messages[0]).toMatchObject({ messageId: 'm1', resolvedAtMs: 552 });
  expect(host.textContent).toContain('Answered');
  expect(host.querySelectorAll('button')).toHaveLength(0);
  expect(host.textContent).not.toContain('working');
  expect(host.textContent).not.toContain('Approved elsewhere');

  await act(async () => latest.refresh());
  expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ afterSeq: 552, workerId: 'w1' }));
  expect(latest.messages[0]?.resolvedAtMs).toBe(552);
});

test('questions-only keeps the newest 500 questions and advances past hidden tail rows', async () => {
  ledger.push(...Array.from({ length: 501 }, (_, i) => message(i + 1)));
  ledger.push(message(502, { kind: 'status' }));
  await act(async () => root.render(<Harness />));
  expect(latest.messages).toHaveLength(500);
  expect(latest.messages[0]?.messageId).toBe('m2');
  expect(latest.messages.at(-1)?.messageId).toBe('m501');
  await act(async () => latest.refresh());
  expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ afterSeq: 502 }));
});
