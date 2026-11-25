import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProjectFlowOverlays, type ProjectFlowOverlaysProps } from '../components/ProjectFlowOverlays.js';

vi.mock('../../loops/public.js', () => ({ useLoops: () => ({ loops: [], status: 'ready', refresh: vi.fn() }) }));
vi.mock('../components/ProjectDeletionDialog.js', () => ({ ProjectDeletionDialog: () => null }));
vi.mock('../components/OpenGitHubModal.js', () => ({ OpenGitHubModal: () => null }));
vi.mock('../components/QuickStartModal.js', () => ({ QuickStartModal: () => null }));
vi.mock('../components/ProgressModal.js', () => ({ ProgressModal: () => null }));

let host: HTMLDivElement;
let root: Root;
const dismissRepository = vi.fn();
const dismissTask = vi.fn();
const retry = vi.fn();
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
async function render(overrides: Partial<ProjectFlowOverlaysProps> = {}) {
  const props = { repositoryFlowError: 'Canvas could not be closed. Try again.',
    onDismissRepositoryFlowError: dismissRepository, onRetryRepositoryFlowError: retry,
    taskWorkspaceError: 'Task was not updated.', onDismissTaskWorkspaceError: dismissTask,
    repositoryFlowBusy: false, repositoryOperation: null, repositoryAction: null,
    onCancelOperation: vi.fn(), openGitHub: {}, quickStart: {}, repositoryDeleteTargetId: null,
    repositories: [], onDeleteTargetChange: vi.fn(), onDeleteRepository: vi.fn(), ...overrides };
  await act(async () => root.render(<ProjectFlowOverlays {...props as ProjectFlowOverlaysProps} />));
}

test('simultaneous errors project into the toast layer without inline wrapper DOM', async () => {
  await render();
  expect(host.querySelector('.fixed')).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  const surfaces = document.body.querySelectorAll('[data-exec-toast]');
  expect(surfaces).toHaveLength(2);
  expect(document.body.textContent).toContain('Canvas could not be closed. Try again.');
  expect(document.body.textContent).toContain('Task was not updated.');
});

test('dismissing an error is controlled and a replacement error remains visible', async () => {
  await render({ taskWorkspaceError: null });
  const close = document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]');
  expect(close).not.toBeNull();
  await act(async () => close!.click());
  expect(dismissRepository).toHaveBeenCalledOnce();
  expect(dismissTask).not.toHaveBeenCalled();
  await render({ repositoryFlowError: 'Canvas could not be saved. Try again.', taskWorkspaceError: null });
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Canvas could not be saved');
});

test('the recovery action retries only the supplied operation', async () => {
  await render({ taskWorkspaceError: null });
  const button = [...document.body.querySelectorAll('button')].find(item => item.textContent === 'Try again');
  await act(async () => button!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(dismissRepository).not.toHaveBeenCalled();
});

test('cleared errors remove the notification viewport', async () => {
  await render({ repositoryFlowError: null, taskWorkspaceError: null });
  expect(host.querySelector('.fixed')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
});
