import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useStudioProject, useStudioWorkspace, type StudioWorkspaceOwner } from '../../studio/public.js';
import '../../studio/runtime/font-loader.js';
import '../../studio/runtime/session-replica.js';
import { encode } from '../../studio/runtime/project-bytes.js';
import { createNativeHostFixture } from '../../studio/__tests__/support/native-host-port.js';
import { TaskPage, type TaskPageProps } from '../screens/TaskPage.js';
import { memoryStorage } from './task-page-resource-fixture.js';


Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let seededUpdate = '';
beforeAll(async () => {
  const fx = await createNativeHostFixture();
  try { seededUpdate = encode(await fx.readUpdate()); }
  finally { await fx.dispose(); }
});

const native = vi.hoisted(() => {
  const activeClients = new Map<string, Set<string>>();
  return {
    activeClients,
    open: vi.fn(),
    close: vi.fn(),
    publish: vi.fn(),
    discard: vi.fn(),
    list: vi.fn(async () => ({ projects: [] })),
    reset() {
      activeClients.clear();
      this.open.mockReset();
      this.close.mockReset();
      this.publish.mockReset();
      this.discard.mockReset();
      this.list.mockClear();
    },
  };
});

vi.mock('../../../platform/tauri/studio/projects.js', () => ({
  studioProjectOpen: native.open,
  studioProjectClose: native.close,
  studioProjectPublishDraft: native.publish,
  studioProjectDiscardDraft: native.discard,
  studioProjectList: native.list,
  studioProjectCreate: vi.fn(),
  studioProjectEdit: vi.fn(),
  studioProjectResolveConflict: vi.fn(),
}));
vi.mock('../../../platform/tauri/studio/sync.js', () => ({
  studioSyncPush: vi.fn(async () => ({ history: { canUndo: false, canRedo: false } })),
  studioUndo: vi.fn(),
  studioRedo: vi.fn(),
  studioViewportReport: vi.fn(),
  studioSelectionReport: vi.fn(),
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async () => () => undefined),
}));
vi.mock(import('../../../components/navigation-guard/public.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  ...(await import('./task-page-resource-mocks.js')).navigationGuardMock(),
}));
vi.mock('../components/LiveTaskChat.js', () => import('./task-page-resource-mocks.js').then((m) => m.liveTaskChatMock()));

const botATab: CanvasWorkspaceTab = {
  id: 'personal:canvas:canvas-1',
  kind: 'canvas',
  title: 'Launch Reel',
  projectId: 'video-bot-a',
  slug: 'launch-reel',
  threadId: 'thread-bot-a',
  draft: true,
  surface: 'editor',
  pageId: null,
};

let latestOwner: StudioWorkspaceOwner | null = null;
let latestState = 'idle';

function RealSessionViewer({ tab }: { tab: CanvasWorkspaceTab }): React.JSX.Element {
  latestOwner = useStudioWorkspace();
  const view = useStudioProject(tab);
  latestState = view.state;
  return <div data-testid="real-editor" data-state={view.state}>{tab.title}</div>;
}

class FixedResizeObserver implements ResizeObserver {
  constructor(cb: ResizeObserverCallback) {
    const rect = { width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0, toJSON: () => ({}) };
    cb([{ target: document.body, contentRect: rect, borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] }], this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  native.reset();
  latestOwner = null;
  latestState = 'idle';
  const update = seededUpdate;
  native.open.mockImplementation(async (args: { client_id: string; editor_project_id?: string }) => {
    const projectId = args.editor_project_id ?? botATab.projectId;
    const set = native.activeClients.get(projectId) ?? new Set<string>();
    set.add(args.client_id);
    native.activeClients.set(projectId, set);
    return {
      projectId,
      title: 'Launch Reel',
      update,
      history: { revision: 1, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
      conflict: { externalChangedFiles: [], mergeConflicts: [] },
    };
  });
  native.close.mockImplementation(async (args: { project_id: string; client_id: string }) => {
    native.activeClients.get(args.project_id)?.delete(args.client_id);
    return {};
  });
  const assertIdle = (projectId: string) => {
    if ((native.activeClients.get(projectId)?.size ?? 0) > 0) {
      throw Object.assign(new Error('Project is busy'), { code: 'busy' });
    }
  };
  native.publish.mockImplementation(async (args: { project_id: string; slug: string }) => {
    assertIdle(args.project_id);
    return { slug: args.slug, dirLabel: args.slug };
  });
  native.discard.mockImplementation(async (args: { project_id: string }) => {
    assertIdle(args.project_id);
    return {};
  });
  vi.stubGlobal('ResizeObserver', FixedResizeObserver);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function pageProps(conversationId: string, storage: TaskPageProps['storage']): TaskPageProps {
  return {
    purpose: 'personal',
    accountId: 'acct-1',
    conversationId,
    storage,
    canvasScope: { threadId: `thread-${conversationId}`, writable: true },
    resolver: {
      resolve: async () => ({
        status: 'ready',
        tab: conversationId === 'bot-a' ? botATab : { ...botATab, id: 'personal:canvas:canvas-2', projectId: 'video-bot-b', threadId: 'thread-bot-b' },
      }),
    },
    worktreePath: null,
    bottomInset: 0,
    onViewChanges: () => undefined,
    onReviewChanges: () => undefined,
    onReconnect: async () => undefined,
    onStartNewChat: () => undefined,
    onStateChange: () => undefined,
    renderViewer: (entry) => (entry.tab?.kind === 'canvas' ? <RealSessionViewer tab={entry.tab} /> : null),
  };
}

test('switching Bot A -> Bot B -> Bot A closes Bot A native binding so Save succeeds without busy', async () => {
  const { storage } = memoryStorage();
  await act(async () => root.render(<TaskPage {...pageProps('bot-a', storage)} />));
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'open-canvas')!.click();
  });
  await act(async () => {
    await vi.waitFor(() => expect(latestState).toBe('ready'), { timeout: 15_000 });
  });
  expect(native.activeClients.get('video-bot-a')?.size).toBe(1);

  await act(async () => root.render(<TaskPage {...pageProps('bot-b', storage)} />));
  await act(async () => {
    await vi.waitFor(() => expect(native.activeClients.get('video-bot-a')?.size ?? 0).toBe(0), { timeout: 5_000 });
  });
  expect(native.close).toHaveBeenCalledTimes(1);

  await act(async () => root.render(<TaskPage {...pageProps('bot-a', storage)} />));
  await act(async () => {
    await vi.waitFor(() => expect(latestState).toBe('ready'), { timeout: 15_000 });
  });
  expect(native.activeClients.get('video-bot-a')?.size).toBe(1);

  let outcome = '';
  await act(async () => {
    outcome = await latestOwner!.publishNamed(botATab.id, { reopen: false });
  });
  expect(outcome).toBe('saved');
  expect(native.publish).toHaveBeenCalledOnce();
}, 30_000);

test('unmounting TaskPage for Home or Project closes active native bindings so returning and Discarding succeeds', async () => {
  const { storage } = memoryStorage();
  await act(async () => root.render(<TaskPage {...pageProps('bot-a', storage)} />));
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'open-canvas')!.click();
  });
  await act(async () => {
    await vi.waitFor(() => expect(latestState).toBe('ready'), { timeout: 15_000 });
  });
  expect(native.activeClients.get('video-bot-a')?.size).toBe(1);

  await act(async () => root.render(<div data-testid="home-screen" />));
  await act(async () => {
    await vi.waitFor(() => expect(native.activeClients.get('video-bot-a')?.size ?? 0).toBe(0), { timeout: 5_000 });
  });
  expect(native.close).toHaveBeenCalledTimes(1);

  await act(async () => root.render(<TaskPage {...pageProps('bot-a', storage)} />));
  await act(async () => {
    await vi.waitFor(() => expect(latestState).toBe('ready'), { timeout: 15_000 });
  });
  let discarded = false;
  await act(async () => {
    discarded = await latestOwner!.discardDraft(botATab.id);
  });
  expect(discarded).toBe(true);
  expect(native.discard).toHaveBeenCalledOnce();
}, 30_000);
