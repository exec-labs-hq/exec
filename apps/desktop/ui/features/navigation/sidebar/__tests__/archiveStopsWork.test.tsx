import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { RunView } from '../../../orchestration/public.js';
import { archiveStopsWork } from '../archiveStopsWork.js';
import { SidebarTaskArchiveButton } from '../SidebarTaskArchiveButton.js';

vi.mock('@astryxdesign/core/AlertDialog', () => ({
  AlertDialog: ({ isOpen, title, actionLabel }: { isOpen: boolean; title: string; actionLabel: string }) =>
    isOpen ? <div role="alertdialog"><h1>{title}</h1><span data-testid="action">{actionLabel}</span></div> : null,
}));

const worker = (liveness: string, extra: object = {}) => ({ liveness, ...extra });
const run = (workers: object[], parent = 'root'): RunView =>
  ({ parentConversationId: parent, workers } as unknown as RunView);
const task = (state: 'idle' | 'working' = 'idle') => ({ conversationId: 'root', state });

test('an idle parent with live descendant workers stops work on archive', () => {
  const workers = [worker('ready'), ...Array.from({ length: 30 }, () => worker('working'))];
  expect(archiveStopsWork(task(), [run(workers)])).toBe(true);
});

test('queued workers, open questions and a working parent also stop work', () => {
  expect(archiveStopsWork(task(), [run([worker('queued')])])).toBe(true);
  expect(archiveStopsWork(task(), [run([worker('ready', { openQuestions: 1 })])])).toBe(true);
  expect(archiveStopsWork(task('working'), [])).toBe(true);
});

test('a generic idle task, finished workers and other tasks runs keep the plain archive', () => {
  expect(archiveStopsWork(task(), [])).toBe(false);
  expect(archiveStopsWork(task(), [run([worker('ready'), worker('stopped'), worker('failed')])])).toBe(false);
  expect(archiveStopsWork(task(), [run([worker('working')], 'other')])).toBe(false);
});

test('the dialog reads canonical work only when opened and labels it Archive and stop', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const stopsWork = vi.fn(() => true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <SidebarTaskArchiveButton id="root" title="T" onArchive={vi.fn()} stopsWork={stopsWork} />));
    expect(stopsWork).not.toHaveBeenCalled();
    await act(async () => host.querySelector('button')?.click());
    expect(host.querySelector('h1')?.textContent).toBe('Archive task?');
    expect(host.querySelector('[data-testid="action"]')?.textContent).toBe('Archive and stop');
  } finally { await act(async () => root.unmount()); }
});
