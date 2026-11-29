import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import type * as TauriClient from '../../../platform/tauri/client.js';
import { LoopsProvider } from '../hooks/useLoopsIndex.js';
import { parseLoopsRoute } from '../model/route.js';
import { LoopsRoot } from '../screens/LoopsRoot.js';

const ipc = vi.hoisted(() => {
  if (typeof window !== 'undefined') Reflect.set(window, '__TAURI_INTERNALS__', {});
  return {
    invoke: vi.fn(),
    listeners: new Map<string, Set<(payload?: unknown) => void>>(),
    emit(event: string, payload?: unknown) {
      for (const fn of ipc.listeners.get(event) ?? []) fn(payload);
    },
  };
});

vi.mock('../../../platform/tauri/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof TauriClient>();
  return {
    ...actual,
    invokeFinite: (cmd: string, args?: unknown) => ipc.invoke(cmd, args),
  };
});

vi.mock('../../../platform/tauri/events.js', () => ({
  on: (name: string, handler: (payload: unknown) => void) => {
    const set = ipc.listeners.get(name) ?? new Set();
    set.add(handler);
    ipc.listeners.set(name, set);
    return Promise.resolve(() => set.delete(handler));
  },
}));

vi.mock('../../conversations/transcript/public.js', () => ({
  HarnessThreadView: ({ conversationId }: { conversationId: string }) => <div data-testid="transcript">{conversationId}</div>,
  useCopyFeedback: () => ({ copied: false, copy: vi.fn() }),
}));
vi.mock('../../workspace/public.js', () => ({
  MarkdownPreview: ({ content }: { content: string }) => <div>{content}</div>,
}));

const projects: Repository[] = [
  { id: 'repo-1', name: 'Exec', path: '/tmp/exec', origin: 'local', baseBranch: 'main' } as Repository,
];

function rawLoop(overrides: Record<string, unknown> = {}) {
  return {
    loopId: 'loop-1',
    repositoryId: 'repo-1',
    repositoryName: 'Exec',
    name: 'Hourly cursor check',
    goal: 'Verify FTS5 parity.',
    schedule: { times: ['09:00', '13:00'], weekdays: 31, timezone: 'UTC' },
    state: 'paused',
    timeLimitSeconds: 1800,
    nextDueAtMs: null,
    version: 2,
    latestRunId: 'run-1',
    latestRunPhase: 'settled',
    latestRunNeedsHuman: true,
    latestRunVerdict: 'blocked',
    pause: { source: 'system', reason: 'blocked', pursuitId: 'pursuit-1' },
    settings: { harnessId: 'codex', modelId: null, effort: null, planPolicy: 'none', deleteWorkspaceOnAchieved: true },
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll('[role="menu"], [role="alertdialog"], [role="dialog"]').forEach((el) => el.remove());
  ipc.listeners.clear();
  vi.clearAllMocks();
});

function Shell({ onOpenWorkspace }: { onOpenWorkspace?: (t: string, c: string) => void }) {
  const [routeStr, setRouteStr] = useState('loops');
  const parsed = parseLoopsRoute(routeStr) ?? { kind: 'index', projectId: null };
  return (
    <LoopsProvider userId="user-1">
      <LoopsRoot
        route={parsed}
        projects={projects}
        userId="user-1"
        onNavigate={setRouteStr}
        onConfirmLeave={async () => true}
        onNavigateAfterLeaveConfirmed={setRouteStr}
        onOpenThread={vi.fn()}
        onOpenWorkspace={onOpenWorkspace}
      />
    </LoopsProvider>
  );
}

test('LoopsRoot recovers from initial load error, navigates across Index -> Detail -> Run -> Resume, and archives cleanly', async () => {
  let definitions = [rawLoop()];
  let resumedRunCreated = false;

  ipc.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'ssh_hosts_list') return { revision: 1, hosts: [] };
    if (cmd === 'loop_list') return definitions;
    if (cmd === 'plan_board_list') return { projectName: 'Exec', items: [], truncated: false };
    if (cmd === 'loop_get') {
      return {
        runs: {
          items: [{
            id: 'run-1', loopId: 'loop-1', pursuitId: 'pursuit-1', verdict: 'blocked', verdictSummary: null,
            userId: 'user-1', organizationId: '', repositoryId: 'repo-1', attemptNo: 1, reseatCount: 0,
            trigger: 'schedule', threadId: 'thread-1', parentConversationId: 'conv-1',
            phase: 'settled', outcome: 'succeeded',
            briefSnapshot: 'Your goal:\nVerify FTS5 parity.\n\nUse the exec-loops-guide skill. Call loop_status first.',
            maxRunSeconds: 1800, reportTimestampMs: 1000, scheduledForMs: 1000, deadlineAtMs: 2000,
            startedAtMs: 1000, endedAtMs: 1500, version: 1, createdAtMs: 1000, updatedAtMs: 1500,
          }],
          nextCursor: null,
        },
      };
    }
    if (cmd === 'loop_run_get') {
      if (args?.run_id === 'run-2') {
        return {
          loop: { id: 'loop-1', name: 'Hourly cursor check', goal: 'Verify FTS5 parity.', schedulePaused: false, pauseSource: null, pauseReason: null },
          run: { id: 'run-2', pursuitId: 'pursuit-1', number: 2, phase: 'running', outcome: null, startedAtMs: 2000, endedAtMs: null, resumedBy: null },
          pause: null,
          resume: { allowed: false, refusal: 'not_paused', messageRequired: false },
          workspace: { threadId: 'thread-1', branch: 'main', conversationId: 'conv-2', archived: false },
          report: null,
          events: [{ atMs: 2000, kind: 'started', code: null, text: 'Resumed Run started.' }],
        };
      }
      return {
        loop: { id: 'loop-1', name: 'Hourly cursor check', goal: 'Verify FTS5 parity.', schedulePaused: true, pauseSource: 'system', pauseReason: 'blocked' },
        run: { id: 'run-1', pursuitId: 'pursuit-1', number: 1, phase: 'settled', outcome: 'succeeded', startedAtMs: 1000, endedAtMs: 1500, resumedBy: resumedRunCreated ? 'run-2' : null },
        pause: {
          code: 'blocked', title: 'Waiting for your answer', happened: 'During scheduled check',
          issue: 'Shard B cursor diverged.', next: 'Answer below and click Resume Run.',
          detail: 'expected=42 actual=41', occurredAtMs: 1500, awaitingInput: true,
          question: 'Should I rebuild the FTS5 index from WAL?',
        },
        resume: { allowed: !resumedRunCreated, refusal: resumedRunCreated ? 'already_resumed' : null, messageRequired: true },
        workspace: { threadId: 'thread-1', branch: 'main', conversationId: 'conv-1', archived: false },
        report: null,
        events: [{ atMs: 1000, kind: 'started', code: null, text: 'Run started.' }],
      };
    }
    if (cmd === 'loop_run_start') {
      resumedRunCreated = true;
      return { runId: 'run-2', admitted: true, reasonCode: null };
    }
    if (cmd === 'loop_archive') {
      definitions = [];
      return {};
    }
    return {};
  });

  ipc.invoke.mockRejectedValueOnce(new Error('signed_out'));
  const onOpenWorkspace = vi.fn();
  await act(async () => root.render(<Shell onOpenWorkspace={onOpenWorkspace} />));

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain("Couldn't load Loops.");
  expect(host.textContent).not.toContain('Start from a template');

  const retryBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
  await act(async () => retryBtn.click());
  expect(host.textContent).toContain('Hourly cursor check');
  expect(host.textContent).toContain('Needs you');

  const rowBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Hourly cursor check, Needs you"]')!;
  await act(async () => rowBtn.click());
  expect(host.textContent).toContain('This Loop paused and needs your attention.');

  const historyRow = host.querySelector<HTMLButtonElement>('[aria-label="Run history"] button[aria-label^="Open Run"]')!;
  await act(async () => historyRow.click());
  expect(host.textContent).toContain('Back to Loop');
  expect(host.textContent).toContain('Should I rebuild the FTS5 index from WAL?');

  const detailsSummary = () => [...host.querySelectorAll('summary')].find((item) => /details/i.test(item.textContent ?? ''))!;
  expect(detailsSummary().textContent).toBe('Show details');
  await act(async () => {
    const details = detailsSummary().parentElement as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  expect(detailsSummary().textContent).toBe('Hide details');

  const textarea = host.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Yes, rebuild FTS5 now.');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const resumeBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Resume Run')!;
  await act(async () => resumeBtn.click());
  expect(onOpenWorkspace).toHaveBeenCalledWith('thread-1', 'conv-2');

  const backToLoop = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Back to Loop')!;
  await act(async () => backToLoop.click());
  const moreBtn = host.querySelector<HTMLButtonElement>('button[aria-label="More actions for Hourly cursor check"]')!;
  await act(async () => moreBtn.click());
  const deleteItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('Delete Loop'))!;
  await act(async () => deleteItem.click());
  const confirmBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === 'Delete Loop')!;
  await act(async () => confirmBtn.click());

  expect(ipc.invoke).toHaveBeenCalledWith('loop_archive', { loop_id: 'loop-1', expected_version: 2 });
  expect(host.textContent).not.toContain('Hourly cursor check');
});
