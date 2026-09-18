import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import { useCompletionSummary } from '../useCompletionSummary.js';

const mocks = vi.hoisted(() => ({ getGitStatus: vi.fn() }));

vi.mock('../../../../../platform/tauri/git/workspace.js', () => ({
  getGitStatus: mocks.getGitStatus,
}));

let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useCompletionSummary> | null = null;
let scrollToBottom: (behavior?: ScrollBehavior) => void;
let scrollCalls: Array<ScrollBehavior | undefined>;

const turn = (id: string, ordinal: number): HarnessLedgerTurn => ({
  id,
  userItemId: `user:${id}`,
  ordinal,
  lifecycleState: null,
  terminalState: 'completed',
  terminalAssistantContract: null,
  outputDisposition: null,
  integrityState: null,
  integrityCode: null,
  integrityCategory: null,
  integrityEventId: null,
  integrityDetail: null,
  settledAt: null,
  completedAt: null,
});

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve: (value: T) => resolve(value) };
}

function Probe({
  conversationId,
  worktreePath,
  turns,
}: {
  conversationId: string;
  worktreePath: string | null;
  turns: HarnessLedgerTurn[];
}): React.JSX.Element {
  const atLatestRef = useRef(true);
  current = useCompletionSummary({
    conversationId,
    worktreePath,
    turns,
    atLatestRef,
    scrollToBottom,
  });
  return <span />;
}

async function render(props: React.ComponentProps<typeof Probe>): Promise<void> {
  await act(async () => {
    root.render(<Probe {...props} />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  scrollCalls = [];
  scrollToBottom = (behavior) => { scrollCalls.push(behavior); };
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('ignores a stale worktree read and renders only the latest completed turn summary', async () => {
  const first = deferred<Array<{ path: string; status: 'M'; additions: number; deletions: number }>>();
  const second = deferred<Array<{ path: string; status: 'M'; additions: number; deletions: number }>>();
  mocks.getGitStatus.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

  await render({ conversationId: 'conversation_1', worktreePath: '/first', turns: [turn('turn_1', 1)] });
  await render({ conversationId: 'conversation_2', worktreePath: '/second', turns: [turn('turn_2', 2)] });
  expect(mocks.getGitStatus).toHaveBeenNthCalledWith(1, '/first');
  expect(mocks.getGitStatus).toHaveBeenNthCalledWith(2, '/second');

  await act(async () => first.resolve([{ path: 'stale.ts', status: 'M', additions: 1, deletions: 0 }]));
  expect(current?.completionSummary).toBeNull();

  await act(async () => second.resolve([{ path: 'current.ts', status: 'M', additions: 3, deletions: 1 }]));
  expect(current?.latestCompletedTurn).toBe('turn_2');
  expect(current?.completionSummary).toEqual(expect.objectContaining({
    conversationId: 'conversation_2',
    worktreePath: '/second',
    turnId: 'turn_2',
    summary: expect.objectContaining({ filesChanged: 1, additions: 3, removals: 1 }),
  }));
  expect(scrollCalls).toEqual(['instant']);
});
