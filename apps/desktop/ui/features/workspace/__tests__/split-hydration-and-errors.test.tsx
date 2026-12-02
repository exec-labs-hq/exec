import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { QuitConfirmation } from '../../../app/console/shell/QuitConfirmation.js';
import { onToastDispatchedForTest } from '../../../components/toast.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { useWorkspaceDiffTabHydration } from '../diffs/useWorkspaceDiffTabHydration.js';
import { useMarkdownTabCommands } from '../documents/useMarkdownTabCommands.js';
import { useWorkspaceFileTabHydration } from '../files/useWorkspaceFileTabHydration.js';
import { useWorkspaceFileTree } from '../files/useWorkspaceFileTree.js';

const filesContent = vi.hoisted(() => ({
  getFileMetadata: vi.fn(),
  readWorkspaceFile: vi.fn(),
  readDirectory: vi.fn(),
  getGitFileAtHead: vi.fn(),
}));

vi.mock('../../../platform/tauri/files/content.js', () => ({
  getFileMetadata: filesContent.getFileMetadata,
  readWorkspaceFile: filesContent.readWorkspaceFile,
}));
vi.mock('../../../platform/tauri/files/entries.js', () => ({
  readDirectory: filesContent.readDirectory,
}));
vi.mock('../../../platform/tauri/git/workspace.js', () => ({
  getGitFileAtHead: filesContent.getGitFileAtHead,
}));
vi.mock('@astryxdesign/core/AlertDialog', () => ({
  AlertDialog: (props: { actionLabel: string; onAction: () => void }) => (
    <button type="button" onClick={props.onAction}>{props.actionLabel}</button>
  ),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('QuitConfirmation uses Quit Exec label and surfaces error toast when onQuit rejects', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  const onQuit = vi.fn().mockRejectedValueOnce(new Error('exit blocked'));

  await act(async () => {
    root.render(<QuitConfirmation isOpen onOpenChange={vi.fn()} onQuit={onQuit} />);
  });
  // The confirmation renders in a body-level host so it stays clickable over onboarding.
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'Quit Exec')!;
  expect(btn).toBeDefined();
  await act(async () => btn.click());
  off();
  expect(toasts).toContain("Couldn't quit Exec. Try again.");
});

test('hydrates unloaded edit and diff tabs visible in workspaceSplit.tabId while primary tab is chat', async () => {
  filesContent.getFileMetadata.mockResolvedValue({
    name: 'notes.ts', path: '/repo/notes.ts', size: 12, modifiedAt: 1, language: 'typescript', mode: 'editable', contentKind: 'text',
  });
  filesContent.readWorkspaceFile.mockImplementation(async (path: string) => ({
    content: `loaded:${path}`, language: 'typescript', readOnly: false,
  }));
  filesContent.getGitFileAtHead.mockResolvedValue('before');

  let currentTabs!: WorkspaceTabsState;
  function Probe({ splitTabId }: { splitTabId: string }) {
    const [tabs, setTabs] = useState<WorkspaceTabsState>({
      activeId: 'chat-1',
      tabs: [
        { id: 'chat-1', kind: 'chat', title: 'Chat', sessionId: null, harnessId: 'claude', selectedModelId: null, threadId: 't1' },
        { id: 'edit-split', kind: 'edit', title: 'notes.ts', path: '/repo/notes.ts', content: null, savedContent: '', language: 'typescript', readOnly: false, dirty: false, error: null, hasErrors: false, metadata: null },
        { id: 'diff-split', kind: 'diff', title: 'diff.ts', path: '/repo/diff.ts', relPath: 'diff.ts', worktreePath: '/repo', original: '', content: null, savedContent: '', language: 'typescript', dirty: false, mode: 'diff', error: null, hasErrors: false },
      ],
    });
    currentTabs = tabs;
    const activeThread = { id: 't1', repositoryId: 'r1', title: 'main', branch: 'main', worktreePath: '/repo', state: 'active' as const, lastActive: 1, pinned: false, createdAt: 1, updatedAt: 1 };
    const activeRepository = { id: 'r1', name: 'Repo', path: '/repo', baseBranch: 'main', origin: 'local' as const, createdAt: 1, updatedAt: 1 };
    useWorkspaceFileTabHydration({
      activeRepository, activeThread, setRepositoryFlowError: vi.fn(), setWorkspaceTabs: setTabs,
      workspaceSplit: { tabId: splitTabId }, workspaceTabs: tabs,
    });
    useWorkspaceDiffTabHydration({
      activeRepository, activeThread, setWorkspaceTabs: setTabs,
      workspaceSplit: { tabId: splitTabId }, workspaceTabs: tabs,
    });
    return null;
  }

  await act(async () => root.render(<Probe splitTabId="edit-split" />));
  await act(async () => Promise.resolve());
  const hydratedEdit = currentTabs.tabs.find((tab) => tab.id === 'edit-split');
  expect(hydratedEdit && 'content' in hydratedEdit ? hydratedEdit.content : null).toBe('loaded:/repo/notes.ts');

  await act(async () => root.render(<Probe splitTabId="diff-split" />));
  await act(async () => Promise.resolve());
  const hydratedDiff = currentTabs.tabs.find((tab) => tab.id === 'diff-split');
  expect(hydratedDiff && 'content' in hydratedDiff ? hydratedDiff.content : null).toBe('loaded:/repo/diff.ts');
});

test('useMarkdownTabCommands shows toast when no project is open and useWorkspaceFileTree keeps tree mounted on subfolder error', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  filesContent.readDirectory
    .mockResolvedValueOnce([{ kind: 'folder', name: 'sub', path: '/repo/sub' }])
    .mockRejectedValueOnce(new Error('eacces'));

  let createMd!: () => void;
  let treeState!: ReturnType<typeof useWorkspaceFileTree<null>>;
  function Probe() {
    createMd = useMarkdownTabCommands({ activeThread: null, setRouteDirect: vi.fn(), setWorkspaceTabs: vi.fn() }).createMarkdownTab;
    treeState = useWorkspaceFileTree({
      filesVersion: 0,
      loadIconManifest: () => Promise.reject(new Error('manifest missing')),
      rootPath: '/repo',
    });
    return null;
  }

  await act(async () => root.render(<Probe />));
  act(() => createMd());
  expect(toasts).toContain('Open a project before creating a Markdown file.');
  expect(treeState.tree).toHaveLength(1);

  await act(async () => treeState.toggleFolder(treeState.tree[0]!));
  off();
  expect(treeState.treeError).toBeNull();
  expect(treeState.tree).toHaveLength(1);
  expect(toasts).toContain("Couldn't open that folder. Try again.");
});
