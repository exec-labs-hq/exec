import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useLibraryOpen, type LibraryOpenPorts } from '../runtime/useLibraryOpen.js';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { newArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { openDraftMarkdownTab } from '../../../entities/workspace-tab/model/markdown-tabs.js';
import { emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { selectWorkspaceLayout } from '../../workspace/public.js';
import type { LibraryItem, LibraryLocation } from '../model/types.js';

const mocks = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock('../runtime/resolve-library-tab.js', () => ({ resolveLibraryTab: mocks.resolve }));

const location: LibraryLocation = {
  key: 'repo:/target',
  repositoryId: 'repo',
  repositoryName: 'Exec',
  threadId: 'target',
  name: 'Fix login',
  path: '/target',
};

const item: LibraryItem = {
  id: 'item',
  kind: 'canvas',
  state: 'draft',
  locationKey: location.key,
  title: 'Login',
  objectId: 'canvas',
  slug: 'login',
  relativePath: '',
  updatedAt: 0,
};

let root: Root;
let host: HTMLDivElement;
let ports: LibraryOpenPorts;
let hook: ReturnType<typeof useLibraryOpen>;

function Probe() {
  hook = useLibraryOpen(ports);
  return null;
}

async function render() {
  await act(async () => {
    root.render(<Probe />);
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => {
    resolve = yes;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  const chat = createUntitledChat('source');
  ports = {
    userId: 'user',
    route: 'library',
    activeThreadIdRef: { current: 'source' },
    workspaceTabsRef: { current: { tabs: [chat], activeId: chat.id } },
    workspaceTabsByThreadRef: { current: {} },
    setWorkspaceTabs: vi.fn(),
    setWorkspaceSplit: vi.fn(),
    setWorkspaceRailVisibility: vi.fn(),
    confirmLeave: vi.fn().mockResolvedValue(true),
    pinCanvas: vi.fn(),
    returnCanvasTab: vi.fn(),
    recordThreadUse: vi.fn(async () => undefined),
    navigateAfterLeaveConfirmed: vi.fn(target => {
      const threadId = target.slice('thread:'.length);
      ports.activeThreadIdRef.current = threadId;
      const nextChat = createUntitledChat(threadId);
      ports.workspaceTabsRef.current = ports.workspaceTabsByThreadRef.current[threadId] ?? {
        tabs: [nextChat],
        activeId: nextChat.id,
      };
    }),
  };
  mocks.resolve.mockResolvedValue(
    newCanvasTab({ projectId: 'canvas', threadId: 'target', slug: 'login', title: 'Login', draft: true }),
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('reads the destination before switching, then preserves its primary chat in a right split', async () => {
  const loaded = deferred<WorkspaceTab>();
  mocks.resolve.mockReturnValue(loaded.promise);
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = hook.open(item, location);
  });
  expect(ports.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
  const tab = newCanvasTab({ projectId: 'canvas', threadId: 'target', slug: 'login', title: 'Login', draft: true });
  await act(async () => {
    loaded.resolve(tab);
    await pending;
  });
  expect(ports.navigateAfterLeaveConfirmed).toHaveBeenCalledExactlyOnceWith('thread:target');
  expect(ports.recordThreadUse).toHaveBeenCalledExactlyOnceWith('target');
  expect(ports.workspaceTabsRef.current.tabs).toContainEqual(tab);
  expect(ports.workspaceTabsRef.current.activeId).not.toBe(tab.id);
  expect(ports.setWorkspaceSplit).toHaveBeenCalledWith({ tabId: tab.id, side: 'right', group: 'canvas' });
  expect(ports.pinCanvas).toHaveBeenCalledWith(tab.id);

  const aliasDraftTab: WorkspaceTab = {
    id: 'alias-draft-tab',
    kind: 'markdown',
    title: 'untitled.md',
    threadId: 'alias-thread',
    path: null,
    content: '# Alias',
    savedContent: '',
    metadata: null,
  };
  ports.workspaceTabsByThreadRef.current['alias-thread'] = {
    tabs: [createUntitledChat('alias-thread'), aliasDraftTab],
    activeId: 'chat-alias',
  };
  await act(async () => {
    await hook.open(
      {
        ...item,
        id: 'alias-draft',
        kind: 'file',
        tabId: 'alias-draft-tab',
        ownerThreadId: 'alias-thread',
      },
      { ...location, threadIds: ['target', 'alias-thread'] },
    );
  });
  expect(ports.navigateAfterLeaveConfirmed).toHaveBeenLastCalledWith('thread:alias-thread');
});

test('leaving and returning to Library retires the previous open request', async () => {
  const loaded = deferred<WorkspaceTab>();
  mocks.resolve.mockReturnValue(loaded.promise);
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = hook.open(item, location);
  });
  ports = { ...ports, route: 'settings' };
  await render();
  ports = { ...ports, route: 'library' };
  await render();
  await act(async () => {
    loaded.resolve(newCanvasTab({ projectId: 'canvas', threadId: 'target', slug: 'login', title: 'Login' }));
    await pending;
  });
  expect(ports.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
});

test('a row cannot be opened in a different location or without an authenticated owner', async () => {
  await render();
  await act(async () => {
    await hook.open(item, { ...location, key: 'another-location' });
  });
  expect(mocks.resolve).not.toHaveBeenCalled();
  ports = { ...ports, userId: null };
  await render();
  await act(async () => {
    await hook.open(item, location);
  });
  expect(mocks.resolve).not.toHaveBeenCalled();
});

test('a cached untitled Markdown draft reopens with its exact unsaved text', async () => {
  const state = openDraftMarkdownTab(emptyWorkspaceTabs(), 'target');
  const draft = state.tabs[0]!;
  if (draft.kind !== 'markdown') throw new Error('Expected Markdown');
  draft.content = 'An unsaved decision';
  ports.workspaceTabsByThreadRef.current.target = state;
  await render();
  await act(async () => {
    await hook.open({ ...item, kind: 'file', tabId: draft.id }, location);
  });
  expect(mocks.resolve).not.toHaveBeenCalled();
  expect(ports.workspaceTabsRef.current.tabs.find(value => value.id === draft.id)).toMatchObject({
    content: 'An unsaved decision',
    path: null,
  });
});

test('switching away from an account and back cannot revive its old pending open', async () => {
  const loaded = deferred<WorkspaceTab>();
  mocks.resolve.mockReturnValue(loaded.promise);
  await render();
  let pending!: Promise<void>;
  await act(async () => {
    pending = hook.open(item, location);
  });
  ports = { ...ports, userId: 'other-user' };
  await render();
  ports = { ...ports, userId: 'user' };
  await render();
  await act(async () => {
    loaded.resolve(newCanvasTab({ projectId: 'canvas', threadId: 'target', slug: 'login', title: 'Login' }));
    await pending;
  });
  expect(ports.navigateAfterLeaveConfirmed).not.toHaveBeenCalled();
  expect(hook.openingId).toBeNull();
});

test('opening a second canvas, artifact, or markdown when the first split tab was activeId opens the clicked item in the split screen instead of showing the first tab', async () => {
  const firstCanvas = newCanvasTab({ projectId: 'first-canvas', threadId: 'target', slug: 'first', title: 'First Canvas' });
  ports.workspaceTabsByThreadRef.current.target = {
    tabs: [firstCanvas],
    activeId: firstCanvas.id,
  };
  const secondCanvas = newCanvasTab({ projectId: 'second-canvas', threadId: 'target', slug: 'second', title: 'Second Canvas' });
  mocks.resolve.mockResolvedValueOnce(secondCanvas);
  await render();
  await act(async () => {
    await hook.open({ ...item, id: 'second', objectId: 'second-canvas', slug: 'second', title: 'Second Canvas' }, location);
  });
  expect(ports.workspaceTabsRef.current.activeId).not.toBe(firstCanvas.id);
  expect(ports.workspaceTabsRef.current.tabs.some(tab => tab.kind === 'chat')).toBe(true);
  expect(ports.setWorkspaceSplit).toHaveBeenLastCalledWith({
    tabId: secondCanvas.id,
    side: 'right',
    group: 'canvas',
  });

  // Now simulate having the split open on First Canvas and opening an Artifact and then a Markdown file in the same thread.
  ports = {
    ...ports,
    workspaceSplit: { tabId: firstCanvas.id, side: 'right', group: 'canvas' },
  };
  const artifact = newArtifactTab({ artifactId: 'art-1', threadId: 'target', slug: 'overview', title: 'Overview Artifact' });
  mocks.resolve.mockResolvedValueOnce(artifact);
  await render();
  await act(async () => {
    await hook.open({ ...item, id: 'art-1', kind: 'artifact', objectId: 'art-1', slug: 'overview', title: 'Overview Artifact' }, location);
  });
  const afterArtifactSplit = vi.mocked(ports.setWorkspaceSplit).mock.calls.at(-1)?.[0];
  expect(afterArtifactSplit).toMatchObject({ tabId: artifact.id, side: 'right', group: 'artifact' });
  const artifactLayout = selectWorkspaceLayout(ports.workspaceTabsRef.current, afterArtifactSplit as never);
  expect(artifactLayout.splitWorkspaceTab?.id).toBe(artifact.id);
  expect(artifactLayout.splitWorkspaceTabs.map(t => t.id)).toEqual([firstCanvas.id, secondCanvas.id, artifact.id]);

  ports = {
    ...ports,
    workspaceSplit: afterArtifactSplit as never,
  };
  const markdown: WorkspaceTab = {
    id: 'md-guide',
    kind: 'markdown',
    title: 'guide.md',
    threadId: 'target',
    path: '/target/docs/guide.md',
    content: '# Guide',
    savedContent: '# Guide',
    metadata: { name: 'guide.md', path: '/target/docs/guide.md', size: 7, modifiedAt: 1, language: 'markdown', mode: 'editable', contentKind: 'text' },
  };
  mocks.resolve.mockResolvedValueOnce(markdown);
  await render();
  await act(async () => {
    await hook.open({ ...item, id: 'md-guide', kind: 'file', state: 'saved', title: 'guide.md', relativePath: 'docs/guide.md', path: '/target/docs/guide.md' }, location);
  });
  const afterMarkdownSplit = vi.mocked(ports.setWorkspaceSplit).mock.calls.at(-1)?.[0];
  const markdownLayout = selectWorkspaceLayout(ports.workspaceTabsRef.current, afterMarkdownSplit as never);
  expect(markdownLayout.splitWorkspaceTab?.id).toBe(markdown.id);
  expect(markdownLayout.splitWorkspaceTabs.map(t => t.id)).toEqual([firstCanvas.id, secondCanvas.id, artifact.id, markdown.id]);
  expect(markdownLayout.primaryWorkspaceTab?.kind).toBe('chat');
});

test('openBrowserUrl navigates to the item worktree and opens the link in an inbuilt browser tab in split', async () => {
  await render();
  await act(async () => {
    await hook.openBrowserUrl(item, location, 'https://docs.exec.test/inbuilt');
  });
  expect(ports.navigateAfterLeaveConfirmed).toHaveBeenCalledWith('thread:target');
  const browser = ports.workspaceTabsRef.current.tabs.find(t => t.kind === 'browser');
  expect(browser).toMatchObject({ kind: 'browser', url: 'https://docs.exec.test/inbuilt' });
  expect(ports.setWorkspaceSplit).toHaveBeenCalledWith({ tabId: browser!.id, side: 'right', group: 'browser' });
});
