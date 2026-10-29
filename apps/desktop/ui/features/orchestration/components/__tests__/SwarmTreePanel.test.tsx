import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunView, WorkerView } from '../../model/contracts.js';
import type { ChildrenPage } from '../../model/digest.js';
import type { OrchestrationMessage } from '../../model/message.js';
import { orchestrationTreeContext } from '../../model/tree.js';
import { contextBarSummary } from '../context-bar-copy.js';
import { OrchestrationTreePanel } from '../OrchestrationTreePanel.js';

const api = vi.hoisted(() => ({ page: vi.fn(), raise: vi.fn(), list: vi.fn(), save: vi.fn(), send: vi.fn() }));
const listeners = vi.hoisted(() => new Map<string, (payload: { threadId: string }) => void>());
vi.mock('../../api/messages.js', () => ({
  orchestrationChildrenPage: api.page,
  orchestrationRaiseRunBudget: api.raise,
  orchestrationMessagesList: api.list,
  orchestrationSendMessage: api.send,
}));
vi.mock('../../api/roles.js', () => ({ orchestrationSaveAdhocAsRole: api.save }));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: (name: string, listener: (payload: { threadId: string }) => void) => {
    listeners.set(name, listener);
    return Promise.resolve(() => {
      if (listeners.get(name) === listener) listeners.delete(name);
    });
  },
}));
vi.mock('@astryxdesign/core/Button', () => ({
  Button: ({ label, clickAction, onClick, isDisabled, type }: {
    label: string; clickAction?: () => void; onClick?: () => void; isDisabled?: boolean; type?: 'button' | 'submit';
  }) => <button type={type ?? 'button'} disabled={isDisabled} onClick={clickAction ?? onClick}>{label}</button>,
}));
vi.mock('@astryxdesign/core/Icon', () => ({ Icon: () => <span /> }));
vi.mock('../../../../components/Modal.js', () => ({
  Modal: ({ title, children, open }: { title: string; children: React.ReactNode; open: boolean }) =>
    open ? <div role="dialog" aria-label={title}>{children}</div> : null,
}));
vi.mock('@astryxdesign/core/TextInput', () => ({ TextInput: () => <input aria-label="Role name" /> }));
vi.mock('@astryxdesign/core/Layout', () => ({
  HStack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  VStack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function worker(id: string, parent: string | null, over: Partial<WorkerView> = {}): WorkerView {
  return {
    id, parentWorkerId: parent, role: parent === null ? 'orchestrator' : 'worker', headline: null,
    roleId: `role-${id}`, roleName: id, planner: false, title: id, mutationCapability: 'read_only',
    liveness: 'working', generation: 1, interfaceMode: 'managed', harnessId: 'codex', modelId: null,
    conversationId: `${id}-c`, lastActivity: null, latestReport: null, lastEventAtMs: 0, startedAtMs: 0,
    endedAtMs: null, mayHaveMutated: false, failureCode: null, holdsWriteLease: false, path: `/root/${id}`, ...over,
  };
}
const runOf = (workers: WorkerView[]): RunView => ({
  runId: 'run-1', threadId: 'thread-1', parentConversationId: 'root-c', parentTitle: 'Root',
  createdAtMs: 0, planDecision: null, workers: [worker('root', null, { path: '/root' }), ...workers],
});
const emptyPage = (over: Partial<ChildrenPage> = {}): ChildrenPage => ({
  children: [], digest: [], page: null, hasMore: false, omittedRosterRows: 0, budgetLeft: 50, ...over,
});

describe('swarm tree panel', () => {
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    for (const fn of Object.values(api)) fn.mockReset();
    listeners.clear();
    api.page.mockResolvedValue(emptyPage());
    api.list.mockResolvedValue({ messages: [], hasMore: false });
    api.raise.mockResolvedValue({ runId: 'run-1', itemBudget: 200 });
    host = document.createElement('div');
    anchor = document.createElement('button');
    document.body.append(host, anchor);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    anchor.remove();
    document.body.innerHTML = '';
  });

  const show = (run: RunView) =>
    act(async () => root.render(<OrchestrationTreePanel run={run} anchor={anchor} onClose={vi.fn()} onOpenNode={vi.fn()} />));
  const press = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
  const byText = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === text);

  it('offers Save as role only for on-the-fly workers, and keeps the rows free of technical labels', async () => {
    await show(runOf([
      worker('racer', 'root', { isolation: 'worktree', roleSource: 'adhoc', mutationCapability: 'mutating' }),
      worker('writer', 'root', { isolation: 'shared', mutationCapability: 'mutating' }),
      worker('kept', 'root', { roleSource: 'adhoc', savedRoleId: 'role-9' }),
    ]));
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/on the fly|separate copy|worktree|edits files/u);
    expect(text).toContain('Saved');
    expect([...document.querySelectorAll('button')].filter((b) => b.textContent === 'Save as role')).toHaveLength(1);

    await press(byText('Save as role'));
    expect(document.querySelector('[role="dialog"][aria-label="Save as role"]')).not.toBeNull();
  });

  it('shows digest rows that page by state, and lets a person allow more items at the limit', async () => {
    api.page.mockImplementation(async (args: { state?: string }) =>
      args.state
        ? emptyPage({ children: [{
            workerId: 'w1', path: '/root/w1', role: 'worker', roleSource: 'builtin', savedRoleId: null, title: 'worker one',
            state: 'done', depth: 1, isolation: 'shared', worktreeId: null, portOffset: null, baseCommitSha: null,
            resultCommitSha: null, promoted: false, activity: null, openQuestions: 0, unread: 0,
          }] })
        : emptyPage({ digest: [{ state: 'done', count: 120, sample: [] }], budgetLeft: 0 }));
    await show(runOf([worker('a', 'root')]));

    expect(document.body.textContent).toContain('done 120');
    await press(byText('Expand'));
    expect(api.page).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-1', state: 'done' }));
    expect(document.body.textContent).toContain('worker one');

    await press(byText('Allow 100 more'));
    expect(api.raise).toHaveBeenCalledWith('run-1', 100);
  });

  describe('open questions', () => {
    const question: OrchestrationMessage = {
      messageId: 'q1', runId: 'run-1', runSeq: 1, fromKind: 'agent', fromWorkerId: 'tests',
      fromPath: '/root/tests', toWorkerId: 'root', toPath: '/root', relation: 'child', kind: 'question',
      authority: 'advisory', reMessageId: null, interrupt: false, text: 'Keep v1 routes?',
      resolvedAtMs: null, createdAtMs: 1, deliveredAtMs: null, promptKind: 'composer',
    };
    const answerTo = (asked: OrchestrationMessage): OrchestrationMessage => ({
      ...asked, messageId: 'a1', runSeq: 2, kind: 'answer', reMessageId: asked.messageId,
      fromWorkerId: 'root', toWorkerId: 'tests', relation: 'parent', text: 'Keep them', createdAtMs: 3,
    });
    const ledgerOf = (rows: OrchestrationMessage[]) =>
      api.list.mockImplementation(async ({ afterSeq }: { afterSeq: number }) => ({
        messages: rows.filter((row) => row.runSeq > afterSeq), hasMore: false,
      }));

    it('has no Messages tab, and shows the question under the agent that asked it', async () => {
      ledgerOf([question, { ...question, messageId: 's1', runSeq: 2, kind: 'status', text: 'Checking routes' }]);
      await show(runOf([worker('tests', 'root'), worker('docs', 'root')]));

      expect(document.querySelector('[role="tab"]')).toBeNull();
      expect(document.body.textContent).not.toContain('Checking routes');
      const asked = document.querySelector('[role="group"][aria-label="Questions"]');
      expect(asked?.textContent).toContain('Keep v1 routes?');
      expect(document.querySelectorAll('[role="group"][aria-label="Questions"]')).toHaveLength(1);
    });

    it('answers a question as the person and drops it once it is answered', async () => {
      ledgerOf([question]);
      await show(runOf([worker('tests', 'root')]));
      await press(byText('Answer'));
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Your answer"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Keep them');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      ledgerOf([question, answerTo(question)]);
      await press(byText('Send'));

      expect(api.send).toHaveBeenCalledWith(expect.objectContaining({
        runId: 'run-1', to: '/root/tests', kind: 'answer', text: 'Keep them', reMessageId: 'q1',
      }));
      expect(document.body.textContent).not.toContain('Keep v1 routes?');
    });

    it('answers a terminal permission prompt with the key that means yes', async () => {
      ledgerOf([{ ...question, promptKind: 'permission' }]);
      await show(runOf([worker('tests', 'root')]));
      expect(byText('Answer')).toBeUndefined();
      await press(byText('Approve'));
      expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ kind: 'answer', text: 'y' }));
    });
  });
});

describe('context bar copy', () => {
  const summary = (workers: WorkerView[]) => contextBarSummary(orchestrationTreeContext(runOf(workers), 'root')!);

  it('names the agents and the one state that needs a person first', () => {
    expect(summary([
      worker('server_impl', 'root', { mutationCapability: 'mutating' }),
      worker('tests', 'root', { liveness: 'needs_parent' }),
      worker('docs', 'root'),
    ])).toEqual({ text: '3 agents', status: { label: '1 needs you', tone: 'warning' } });
    expect(summary([
      worker('a', 'root', { liveness: 'needs_parent' }),
      worker('b', 'root', { liveness: 'needs_parent' }),
    ]).status.label).toBe('2 need you');
  });

  it('counts the agents at work, whether or not they run in a separate copy', () => {
    expect(summary([
      worker('a', 'root', { isolation: 'worktree' }),
      worker('b', 'root', { isolation: 'worktree' }),
      worker('c', 'root', { isolation: 'worktree', liveness: 'ready' }),
    ])).toEqual({ text: '3 agents', status: { label: '2 working', tone: 'active' } });
    expect(summary([worker('a', 'root')])).toEqual({ text: '1 agent', status: { label: '1 working', tone: 'active' } });
  });

  it('says when everything is done, and keeps a stop from looking like an error', () => {
    expect(summary([worker('a', 'root', { liveness: 'ready' }), worker('b', 'root', { liveness: 'ready' })]).status)
      .toEqual({ label: 'Done', tone: 'success' });
    expect(summary([worker('a', 'root', { liveness: 'stopped' }), worker('b', 'root', { liveness: 'ready' })]).status)
      .toEqual({ label: '1 stopped', tone: 'neutral' });
    expect(summary([worker('a', 'root', { liveness: 'failed' }), worker('b', 'root', { liveness: 'stopped' })]).status)
      .toEqual({ label: '1 failed', tone: 'danger' });
    expect(summary([worker('a', 'root', { liveness: 'queued' })]).status).toEqual({ label: 'Queued', tone: 'neutral' });
  });

  it('shows what a worker is doing, in few words, beside its own state', () => {
    const leaf = orchestrationTreeContext(runOf([
      worker('tests', 'root', { headline: 'Running the billing suite against staging today', liveness: 'needs_parent' }),
    ]), 'tests-c')!;
    expect(contextBarSummary(leaf)).toEqual({
      text: 'Running the billing suite against',
      status: { label: 'Needs you', tone: 'warning' },
    });
  });
});
