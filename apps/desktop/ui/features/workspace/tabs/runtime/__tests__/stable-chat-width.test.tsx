import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import { useWorkspaceLayout, type WorkspaceLayoutRuntime } from '../../../hooks/useWorkspaceLayout.js';
import { workspaceComposerDockInsets } from '../../../../conversations/composer/workspace/model/workspace-composer-layout.js';

let host: HTMLDivElement;
let root: Root;
let layout: WorkspaceLayoutRuntime;
let width = 1400;
let viewportWidth = 1400;
const observers = new Set<() => void>();
const chat = { id: 'chat', kind: 'chat' as const, title: 'Chat', sessionId: null, threadId: 'thread', harnessId: null, selectedModelId: null };
const media = {
  browser: { id: 'browser', kind: 'browser' as const, title: 'Browser', url: '', webviewLabel: 'browser' },
  computer: { id: 'computer', kind: 'computer' as const, title: 'Computer' },
  canvas: { id: 'canvas', kind: 'canvas' as const, title: 'Canvas', projectId: 'project', slug: 'design', threadId: 'thread', pageId: null },
  artifact: { id: 'artifact', kind: 'artifact' as const, title: 'Artifact', artifactId: 'a', slug: 'a', threadId: 'thread', versionId: null },
};

function Probe({ tabs }: { tabs: WorkspaceTabsState }) {
  layout = useWorkspaceLayout({ hasActiveThread: true, isLive: true, workspaceTabs: tabs });
  return layout.hasWorkspaceSplit ? <div ref={layout.containerRef} /> : null;
}

beforeEach(() => {
  width = 1400;
  viewportWidth = 1400;
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this === document.documentElement ? viewportWidth : width;
  });
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe() { observers.add(this.callback); }
    disconnect() { observers.delete(this.callback); }
  });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  observers.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

async function open(kind: keyof typeof media, side: 'left' | 'right' = 'right') {
  await act(async () => root.render(<Probe tabs={{ tabs: [chat, media[kind]], activeId: 'chat' }} />));
  await act(async () => {
    layout.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    layout.setWorkspaceSplit({ tabId: kind, side });
  });
}

async function resize(nextWidth: number) {
  width = nextWidth;
  await act(async () => observers.forEach(callback => callback()));
}

test('worktree layout defaults to both rails and limits them only while a left or right split renders', async () => {
  await act(async () => root.render(<Probe tabs={{ tabs: [chat, media.browser], activeId: 'chat' }} />));
  expect(layout.sidebarOpen).toBe(true);
  expect(layout.showRight).toBe(true);
  for (const side of ['left', 'right'] as const) {
    await act(async () => layout.setWorkspaceSplit({ tabId: 'browser', side }));
    expect(layout.sidebarOpen && layout.showRight).toBe(false);
    await act(async () => layout.showSidePanel('right', true));
    expect(layout.sidebarOpen).toBe(false);
    await act(async () => layout.showSidePanel('left', true));
    expect(layout.showRight).toBe(false);
    await act(async () => layout.setWorkspaceSplit(null));
    await act(async () => layout.showSidePanel('right', true));
    expect(layout.sidebarOpen).toBe(true);
    expect(layout.showRight).toBe(true);
  }
});

test.each(['browser', 'computer', 'canvas', 'artifact'] as const)('%s keeps chat and composer widths when either rail opens', async kind => {
  await open(kind);
  const initial = layout.effectiveLeftWidth!;
  await act(async () => layout.showSidePanel('left', true));
  await resize(1140);
  expect(layout.effectiveLeftWidth).toBe(initial);
  await act(async () => layout.showSidePanel('right', true));
  await resize(1100);
  expect(layout.sidebarOpen).toBe(false);
  expect(layout.showRight).toBe(true);
  expect(layout.effectiveLeftWidth).toBe(initial);
  const insets = workspaceComposerDockInsets('chat', 'chat', width, layout.effectiveLeftWidth);
  expect(width - insets!.left - insets!.right).toBe(initial);
});

test('window resizing clamps only when necessary and restores the default chat minimum', async () => {
  await open('browser');
  const initial = layout.effectiveLeftWidth!;
  await resize(1100);
  expect(layout.effectiveLeftWidth).toBe(initial);
  await resize(700);
  expect(layout.effectiveLeftWidth).toBe(459);
  await resize(300);
  expect(layout.effectiveLeftWidth).toBe(150);
  await resize(1600);
  expect(layout.effectiveLeftWidth).toBe(initial);
  expect(layout.bounds.min).toBe(initial);
  expect(layout.bounds.max).toBe(1359);
});

test.each(['browser', 'computer', 'canvas', 'artifact'] as const)('%s resizes above the default chat minimum and preserves the chosen width across rails', async kind => {
  await open(kind);
  const initial = layout.effectiveLeftWidth!;
  expect(layout.isResizable).toBe(true);
  await act(async () => layout.requestResize(240));
  expect(layout.effectiveLeftWidth).toBe(initial);
  await act(async () => layout.requestResize(1000));
  expect(layout.effectiveLeftWidth).toBe(1000);
  await act(async () => layout.requestResize(2000));
  expect(layout.effectiveLeftWidth).toBe(1159);
  await act(async () => layout.requestResize(initial + 120));
  expect(layout.effectiveLeftWidth).toBe(initial + 120);
  await act(async () => layout.showSidePanel('right', true));
  await resize(1100);
  expect(layout.effectiveLeftWidth).toBe(initial + 120);
  await resize(600);
  expect(layout.effectiveLeftWidth).toBe(359);
  expect(layout.bounds.min).toBe(359);
  expect(layout.isResizable).toBe(false);
  await resize(1400);
  expect(layout.effectiveLeftWidth).toBe(initial + 120);
  await act(async () => layout.requestResize(initial - 50));
  expect(layout.effectiveLeftWidth).toBe(initial);
});

test('closing and reopening a split captures its new default width', async () => {
  await open('browser');
  await act(async () => layout.requestResize(780));
  await act(async () => layout.setWorkspaceSplit(null));
  viewportWidth = 1200;
  await resize(1200);
  await act(async () => layout.setWorkspaceSplit({ tabId: 'browser', side: 'right' }));
  expect(layout.effectiveLeftWidth).toBe(Math.round(1199 * 0.4));
});

test('a split opened with a rail visible uses the same maximum as the unobstructed workspace', async () => {
  await act(async () => root.render(<Probe tabs={{ tabs: [chat, media.browser], activeId: 'chat' }} />));
  width = 1140;
  await act(async () => layout.setWorkspaceSplit({ tabId: 'browser', side: 'right' }));
  expect(layout.effectiveLeftWidth).toBe(Math.round(1399 * 0.4));
});

test('ordinary and media splits resize independently without inheriting an undersized chat width', async () => {
  const note = { id: 'note', kind: 'markdown' as const, title: 'Notes', path: '/notes.md', threadId: 'thread', content: '', savedContent: '', metadata: null };
  await act(async () => root.render(<Probe tabs={{ tabs: [chat, note, media.browser], activeId: 'chat' }} />));
  await act(async () => {
    layout.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    layout.setWorkspaceSplit({ tabId: 'note', side: 'right' });
  });
  expect(layout.isResizable).toBe(true);
  await act(async () => layout.requestResize(420));
  expect(layout.effectiveLeftWidth).toBe(420);
  await act(async () => layout.setWorkspaceSplit({ tabId: 'browser', side: 'right' }));
  expect(layout.isResizable).toBe(true);
  expect(layout.effectiveLeftWidth).toBe(Math.round(1399 * 0.4));
  await act(async () => layout.requestResize(700));
  expect(layout.effectiveLeftWidth).toBe(700);
  await act(async () => layout.setWorkspaceSplit({ tabId: 'note', side: 'right' }));
  expect(layout.isResizable).toBe(true);
  expect(layout.effectiveLeftWidth).toBe(420);
  await resize(1100);
  expect(layout.effectiveLeftWidth).toBe(Math.round(1099 * 420 / 1399));
});

/** The chat pane is the physical right pane on a left-side split. */
const chatWidthOnLeftSplit = (): number => width - 1 - layout.effectiveLeftWidth!;

test.each(['browser', 'computer', 'canvas', 'artifact'] as const)('%s on the left keeps the chat pane at its default width across rails and window resizes', async kind => {
  await open(kind, 'left');
  const initial = chatWidthOnLeftSplit();
  expect(initial).toBe(Math.round(1399 * (kind === 'canvas' ? 0.38 : 0.4)));
  expect(layout.chatMinWidth).toBe(initial);
  await act(async () => layout.showSidePanel('left', true));
  await resize(1140);
  expect(chatWidthOnLeftSplit()).toBe(initial);
  await resize(1600);
  expect(chatWidthOnLeftSplit()).toBe(initial);
});

test('a left split cannot shrink chat below its default width but can grow it', async () => {
  await open('browser', 'left');
  const initial = chatWidthOnLeftSplit();
  expect(layout.isResizable).toBe(true);
  // Dragging the divider right would squeeze chat, so it stops at the default.
  await act(async () => layout.requestResize(2000));
  expect(chatWidthOnLeftSplit()).toBe(initial);
  await act(async () => layout.requestResize(400));
  expect(chatWidthOnLeftSplit()).toBe(width - 1 - 400);
  await act(async () => layout.showSidePanel('right', true));
  await resize(1300);
  expect(chatWidthOnLeftSplit()).toBe(1400 - 1 - 400);
});
