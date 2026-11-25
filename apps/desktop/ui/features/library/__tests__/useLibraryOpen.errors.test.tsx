import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SettingsError } from '../../settings/public.js';
import { onToastDispatchedForTest } from '../../../components/toast.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import type { LibraryItem, LibraryLocation } from '../model/types.js';
import { useLibraryOpen, type LibraryOpenPorts } from '../runtime/useLibraryOpen.js';

const location: LibraryLocation = {
  key: 'repo:/target',
  repositoryId: 'repo',
  repositoryName: 'Exec',
  threadId: null,
  name: 'Exec',
  path: '/target',
};

const item: LibraryItem = {
  id: 'doc-1',
  kind: 'file',
  state: 'saved',
  locationKey: location.key,
  title: 'README.md',
  relativePath: 'README.md',
  updatedAt: 1,
};

let host: HTMLDivElement;
let root: Root;
let hook: ReturnType<typeof useLibraryOpen>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('preserves workspace-required message when project has no thread and toasts on missing item', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  const ports: LibraryOpenPorts = {
    userId: 'user',
    route: 'library',
    activeThreadIdRef: { current: null },
    workspaceTabsRef: { current: emptyWorkspaceTabs() },
    workspaceTabsByThreadRef: { current: {} },
    setWorkspaceTabs: vi.fn(),
    setWorkspaceSplit: vi.fn(),
    setWorkspaceRailVisibility: vi.fn(),
    confirmLeave: vi.fn().mockResolvedValue(true),
    navigateAfterLeaveConfirmed: vi.fn(),
    pinCanvas: vi.fn(),
    returnCanvasTab: vi.fn(),
  };
  function Probe() {
    hook = useLibraryOpen(ports);
    return hook.error ? <SettingsError message={hook.error} /> : null;
  }

  await act(async () => root.render(<Probe />));

  await act(async () => hook.open({ ...item, missing: true }, location));
  expect(hook.error).toBe('This item is no longer on disk. Refresh the library and try again.');
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain(
    'This item is no longer on disk. Refresh the library and try again.',
  );

  await act(async () => hook.open(item, location));
  off();
  expect(toasts).toEqual([]);
  expect(hook.error).toBe('Open a workspace in this project before opening its files.');
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain(
    'Open a workspace in this project before opening its files.',
  );
});
