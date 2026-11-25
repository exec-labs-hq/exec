import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { onToastDispatchedForTest } from '../../../components/toast.js';
import type { OperationSnapshot } from '../../../platform/tauri/operations.js';
import { OpenGitHubModal } from '../components/OpenGitHubModal.js';
import { useRepositoryFlow, type RepositoryFlow } from '../hooks/useRepositoryFlow.js';

const native = vi.hoisted(() => ({
  pickFolder: vi.fn(),
  getRepositoryDefaults: vi.fn().mockResolvedValue({ repositoriesRoot: '/repos' }),
  getOperation: vi.fn(),
  eventHandlers: new Map<string, (payload: unknown) => void>(),
}));

vi.mock('../../../platform/tauri/projects/picker.js', () => ({ pickFolder: native.pickFolder }));
vi.mock('../../../platform/tauri/projects/workspace.js', () => ({ getRepositoryDefaults: native.getRepositoryDefaults }));
vi.mock('../../../platform/tauri/projects/operations.js', () => ({
  getOperation: native.getOperation,
  cancelOperation: vi.fn(),
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (event: string, handler: (payload: unknown) => void) => {
    native.eventHandlers.set(event, handler);
    return () => native.eventHandlers.delete(event);
  }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  native.eventHandlers.clear();
  native.getRepositoryDefaults.mockResolvedValue({ repositoriesRoot: '/repos' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('useRepositoryFlow catches pickFolder failures with repositoryFlowError without duplicate imperative toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  native.pickFolder.mockRejectedValueOnce(new Error('dialog unavailable'));

  let flow!: RepositoryFlow;
  function Probe() {
    flow = useRepositoryFlow({
      userId: 'u1',
      confirmLeave: async () => true,
      goHomeForNewWork: vi.fn(),
      openThreadWorkspace: vi.fn(),
      operations: { runOperation: vi.fn() },
      workspace: { value: { version: 1, repositories: [], threads: [] }, setValue: vi.fn() },
    });
    return flow.repositoryFlowError ? <ErrorNotice title="Couldn't complete that action" description={flow.repositoryFlowError} /> : null;
  }

  await act(async () => root.render(<Probe />));
  await act(async () => flow.openLocalRepository());
  off();

  expect(flow.repositoryFlowError).toBe("Couldn't open folder picker. Try again.");
  expect(toasts).toEqual([]);
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain("Couldn't open folder picker. Try again.");
});

test('OpenGitHubModal surfaces clone failure and folder picker failure with toasts', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  const failedOp: OperationSnapshot = {
    id: 'op-1',
    kind: 'clone_repository',
    state: 'failed',
    phase: 'cloning',
    message: 'Cloning repository...',
    startedAtMs: 1,
    lastProgressAtMs: 2,
  };
  native.getOperation.mockResolvedValue(failedOp);
  const onBrowse = vi.fn().mockRejectedValueOnce(new Error('picker failed'));
  const onStartClone = vi.fn().mockResolvedValue({ ...failedOp, state: 'running' });

  await act(async () => {
    root.render(
      <OpenGitHubModal
        open
        defaultLocation="/repos"
        onClose={vi.fn()}
        onBrowse={onBrowse}
        onStartClone={onStartClone}
        onCompleted={vi.fn()}
        onConnectGitHub={vi.fn()}
      />,
    );
  });

  const browseBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Browse'))!;
  await act(async () => browseBtn.click());
  expect(toasts).toContain("Couldn't open folder picker. Try again.");

  const urlInput = document.body.querySelector<HTMLInputElement>('input[placeholder="https://github.com/user/repo.git"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(urlInput, 'https://github.com/acme/repo.git');
    urlInput.dispatchEvent(new Event('input', { bubbles: true }));
    urlInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const form = document.body.querySelector('form')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  off();

  expect(toasts).toContain("Couldn't clone repository. Check the URL and your network, then try again.");
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
});
