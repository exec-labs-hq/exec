import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useComposerRuntime, type ComposerRuntime } from '../useComposerRuntime.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';

vi.mock('../../../../terminal/public.js', () => ({ useTerminalAgentCatalog: () => ({ items: [] }), launchableTerminalAgents: () => [], launchableSelectorTerminals: () => [] }));
vi.mock('../useComposerClearance.js', () => ({ useComposerClearance: () => ({ composerDockRef: { current: null }, composerClearance: { height: 40, gap: 8 } }) }));
vi.mock('../../workspace/useMultipleConversationTargets.js', () => ({ useMultipleConversationTargets: () => false }));

const chat: WorkspaceTab = {
  id: 'chat', kind: 'chat', title: 'Chat', sessionId: null, threadId: 'thread',
  harnessId: null, selectedModelId: null,
};
const canvas: WorkspaceTab = {
  id: 'canvas', kind: 'canvas', title: 'Onboarding', projectId: 'cp_1',
  slug: 'onboarding', threadId: 'thread', pageId: 'page-2',
};
const openSaved = vi.fn(async () => true);
const editor = { ...canvas, id: 'video-editor', surface: 'editor' as const };
const setWorkspaceSplit = vi.fn();
let latestTabs: WorkspaceTabsState;
let seen: ComposerRuntime;
let removeCanvas: () => void;
let host: HTMLDivElement;
let root: Root;

function Harness({ threadId = 'thread', reopenEditor = false }: { threadId?: string; reopenEditor?: boolean }) {
  const [tabs, setTabs] = useState<WorkspaceTabsState>(() => reopenEditor
    ? { tabs: [chat, editor], activeId: chat.id }
    : { tabs: [chat, canvas], activeId: chat.id });
  latestTabs = tabs;
  removeCanvas = () => setTabs((current) => ({ ...current, tabs: [chat] }));
  seen = useComposerRuntime({
    home: {
      pendingComposerPastedText: [], pendingComposerText: '',
      takePendingComposerPastedText: vi.fn(), takePendingComposerText: vi.fn(),
    },
    workspace: {
      activeTaskConversationId: null, activeThreadId: threadId, activeWorkspaceTab: chat,
      conversationsVersion: 0, hasActiveThread: true, hasWorkspaceSplit: !reopenEditor, isLive: true,
      physicalLeftWorkspaceTab: chat, primaryWorkspaceTab: chat,
      split: { side: 'right' }, splitWorkspaceTab: tabs.tabs.find((tab) => tab.id === canvas.id) ?? null,
      splitContainerWidth: 1000, splitLeftWidth: 380, untitledConversationTitle: 'New chat', workspaceTabs: tabs,
    },
    lifetimeKey: 'user:thread',
  }, {
    workspace: {
      createConversation: vi.fn(), openSavedConversation: openSaved,
      setActiveThreadId: vi.fn(), setWorkspaceRailVisibility: vi.fn(),
      setWorkspaceTabs: setTabs, setWorkspaceSplit,
    },
  });
  return <div><textarea aria-label="Canvas text editor" /><div data-tab="chat" /></div>;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  openSaved.mockReset().mockResolvedValue(true);
  setWorkspaceSplit.mockClear();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('pin and release are visible to input synchronously before React publishes destination state', async () => {
  await act(async () => root.render(<Harness />));
  await act(async () => {
    expect(seen.promptCanvas).toBeNull();
    seen.pinCanvas(canvas.id);
    expect(seen.isCanvasFocused(canvas.id)).toBe(true);
    expect(seen.promptCanvas).toBeNull();
  });
  expect(seen.promptCanvas?.id).toBe(canvas.id);
  expect(seen.composerOwnerTab).toBe(chat);
  host.querySelector('textarea')!.focus();
  expect(seen.isCanvasFocused(canvas.id)).toBe(true);
  await act(async () => {
    seen.releaseCanvasPin();
    expect(seen.isCanvasFocused(canvas.id)).toBe(false);
  });
});

test.each(['conversation', 'document', 'terminal', 'new'] as const)(
  'an explicit %s destination retires the same Canvas pin', async (destination) => {
    await act(async () => root.render(<Harness />));
    await act(async () => seen.pinCanvas(canvas.id));
    expect(seen.isCanvasFocused(canvas.id)).toBe(true);
    await act(async () => {
      const target = seen.promptDestination!;
      if (destination === 'conversation') target.onSelectConversation();
      else if (destination === 'document') target.onSelectDocument('doc');
      else if (destination === 'terminal') target.onSelectTerminalTab('terminal');
      else target.onNewConversation();
      expect(seen.isCanvasFocused(canvas.id)).toBe(false);
    });
    expect(seen.promptCanvas).toBeNull();
  },
);

test('an unsuccessful conversation reveal keeps Canvas selected; success releases it', async () => {
  await act(async () => root.render(<Harness />));
  await act(async () => seen.pinCanvas(canvas.id));
  openSaved.mockResolvedValueOnce(false);
  const item = { conversationId: 'saved' } as Parameters<NonNullable<ComposerRuntime['promptDestination']>['onOpenConversation']>[0];
  await act(async () => { expect(await seen.promptDestination!.onOpenConversation(item)).toBe(false); });
  expect(seen.isCanvasFocused(canvas.id)).toBe(true);
  await act(async () => { expect(await seen.promptDestination!.onOpenConversation(item)).toBe(true); });
  expect(seen.isCanvasFocused(canvas.id)).toBe(false);
});

test('closing the selected tab clears its destination and excludes a same-id foreign-thread tab', async () => {
  await act(async () => root.render(<Harness />));
  await act(async () => seen.pinCanvas(canvas.id));
  await act(async () => root.render(<Harness threadId="other-thread" />));
  expect(seen.isCanvasFocused(canvas.id)).toBe(false);
  expect(seen.promptCanvas).toBeNull();
  await act(async () => root.render(<Harness />));
  await act(async () => seen.pinCanvas(canvas.id));
  await act(async () => removeCanvas());
  expect(seen.isCanvasFocused(canvas.id)).toBe(false);
  expect(seen.promptCanvas).toBeNull();
});

test('reopening a video editor tab leaves its managed companion selected', async () => {
  await act(async () => root.render(<Harness reopenEditor />));
  await act(async () => seen.activateWorkspaceTab(editor.id));
  expect(seen.promptCanvas?.id).toBe(editor.id);
  expect(latestTabs.activeId).toBe(chat.id);
  expect(setWorkspaceSplit).toHaveBeenCalledWith({ tabId: editor.id, side: 'right', group: 'canvas' });
});
