import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../components/toast.js';
import type {
  AgentSessionReason,
  AgentSessionSummary,
} from '../../../../entities/agent-session/model/contracts.js';
import type { AgentSessionsView } from '../useAgentSessions.js';
import { useAgentSessionPaneController } from '../useAgentSessionPaneController.js';

const mocks = vi.hoisted(() => ({
  useAgentSessions: vi.fn(),
}));

vi.mock('../useAgentSessions.js', () => ({
  useAgentSessions: mocks.useAgentSessions,
}));

let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useAgentSessionPaneController> | null = null;
let view: AgentSessionsView;

const session: AgentSessionSummary = {
  id: 'session_1',
  origin: 'exec',
  experience: 'managed',
  agentId: 'codex',
  title: 'Fix the tests',
  updatedAt: 1,
  resume: 'available',
  resumeReason: null,
  workingCopyLabel: null,
  canContinue: true,
  stale: false,
};

function createView(overrides: Partial<AgentSessionsView> = {}): AgentSessionsView {
  return {
    rows: [session],
    coverage: [],
    initialLoading: false,
    refreshing: false,
    loadingMore: false,
    failure: null,
    partial: null,
    stale: false,
    updatedAt: 1,
    total: 1,
    hasMore: false,
    refresh: vi.fn(),
    loadMore: vi.fn(),
    ...overrides,
  };
}

function Probe({
  onResume,
  onContinue,
}: {
  onResume: (value: AgentSessionSummary) => Promise<AgentSessionReason | null>;
  onContinue: (value: AgentSessionSummary, agentId: string) => Promise<AgentSessionReason | null>;
}): JSX.Element {
  current = useAgentSessionPaneController({
    repositoryId: 'repository_1',
    threadId: 'thread_1',
    onResume,
    onContinue,
  });
  return <div ref={current.scrollerRef} />;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  view = createView();
  mocks.useAgentSessions.mockImplementation(() => view);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  current = null;
  vi.clearAllMocks();
});

async function render(
  onResume = vi.fn<(value: AgentSessionSummary) => Promise<AgentSessionReason | null>>().mockResolvedValue(null),
  onContinue = vi.fn<(value: AgentSessionSummary, agentId: string) => Promise<AgentSessionReason | null>>().mockResolvedValue(null),
): Promise<void> {
  await act(async () => root.render(<Probe onResume={onResume} onContinue={onContinue} />));
}

test('uses all-project scope and loads a next page when a short list cannot overflow', async () => {
  view = createView({ hasMore: true });
  await render();
  expect(view.loadMore).toHaveBeenCalledOnce();
  expect(mocks.useAgentSessions).toHaveBeenLastCalledWith('repository_1', 'thread_1');

  await act(async () => current?.setScope('all'));
  expect(current?.effectiveRepositoryId).toBe('all');
  expect(mocks.useAgentSessions).toHaveBeenLastCalledWith('all', 'thread_1');
});

test('keeps row failure cleanup, menu targeting, and continuation single-flight in the controller', async () => {
  const onResume = vi.fn<(value: AgentSessionSummary) => Promise<AgentSessionReason | null>>().mockResolvedValue('source_changed');
  let releaseContinue: ((reason: AgentSessionReason | null) => void) | undefined;
  const onContinue = vi.fn<(value: AgentSessionSummary, agentId: string) => Promise<AgentSessionReason | null>>(
    () => new Promise<AgentSessionReason | null>((resolve) => { releaseContinue = resolve; }),
  );
  await render(onResume, onContinue);

  await act(async () => current?.resume(session));
  expect(current?.rowFailure).toEqual({ id: 'session_1', reason: 'source_changed' });

  view = createView({ rows: [] });
  await act(async () => {
    root.render(<Probe onResume={onResume} onContinue={onContinue} />);
    await Promise.resolve();
  });
  expect(current?.rowFailure).toBeNull();

  const trigger = document.createElement('button');
  await act(async () => current?.openMenu(session, { x: 8, y: 12 }, trigger));
  expect(current?.menu?.at).toEqual({ x: 8, y: 12 });
  expect(current?.menuTrigger()).toBe(trigger);
  await act(async () => current?.continueFromMenu());
  expect(current?.menu).toBeNull();
  expect(current?.continuing).toEqual(session);

  let first: Promise<void> | undefined;
  let second: Promise<void> | undefined;
  await act(async () => {
    first = current?.confirmContinuation('pi');
    second = current?.confirmContinuation('pi');
    await Promise.resolve();
  });
  expect(onContinue).toHaveBeenCalledOnce();
  expect(onContinue).toHaveBeenCalledWith(session, 'pi', 'repository_1');
  releaseContinue?.(null);
  await act(async () => {
    await first;
    await second;
  });
  expect(current?.busyId).toBeNull();
});

test('catches rejected resume and continuation calls into rowFailure and toast', async () => {
  const toasts: Array<{ body: string; uniqueID: string }> = [];
  const off = onToastDispatchedForTest((event) => toasts.push({ body: event.body, uniqueID: event.uniqueID }));
  const onResume = vi.fn().mockRejectedValueOnce({ code: 'agent_session.timed_out' });
  const onContinue = vi.fn().mockRejectedValueOnce(new Error('unexpected native panic'));
  await render(onResume, onContinue);

  await act(async () => current?.resume(session));
  expect(current?.rowFailure).toEqual({ id: 'session_1', reason: 'timed_out' });

  await act(async () => current?.openContinuation(session));
  await act(async () => current?.confirmContinuation('pi'));
  off();

  expect(current?.rowFailure).toEqual({ id: 'session_1', reason: 'internal' });
  expect(toasts).toEqual([
    { body: 'That took too long. Try again.', uniqueID: 'session:session_1' },
    { body: "That didn't work. Try again.", uniqueID: 'session:session_1' },
  ]);
});
