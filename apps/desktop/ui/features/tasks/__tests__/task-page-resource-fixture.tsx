import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, vi } from 'vitest';
import type { BrowserWorkspaceTab, CanvasWorkspaceTab, EditWorkspaceTab, MarkdownWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { PanelResolveResult, PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import type { PanelStoragePort } from '../model/resource-panel-storage.js';
import { TaskPage, type TaskPageProps, type TaskPanelPresentation } from '../screens/TaskPage.js';
import { chatMounts, viewerMounts } from './task-page-resource-state.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export const tab: MarkdownWorkspaceTab = { id: 'viewer', kind: 'markdown', title: 'Report', path: null, threadId: 't', content: 'x', savedContent: 'x', metadata: null };
export const canvasTab: CanvasWorkspaceTab = { id: 'personal:canvas:canvas-1', kind: 'canvas', title: 'Layout', projectId: 'canvas-1', slug: 's', threadId: 't', draft: true, pageId: null };
export const browserTab: BrowserWorkspaceTab = { id: 'browser:b1', kind: 'browser', title: 'Docs', webviewLabel: 'browser-b1', url: 'https://docs.test' };
export const dirtyEditTab: EditWorkspaceTab = {
  id: 'viewer', kind: 'edit', title: 'Report', path: 'personal:doc:doc-1', content: 'x', savedContent: 'y', language: 'markdown',
  dirty: true, readOnly: false, metadata: null, error: null, hasErrors: false,
};
export const readyWith = (ready: MarkdownWorkspaceTab | CanvasWorkspaceTab | EditWorkspaceTab | BrowserWorkspaceTab): PanelResolveResult => ({ status: 'ready', tab: ready });
export const resolverFor = (result: PanelResolveResult): PanelResourceResolverPort => ({ resolve: async () => result });
export const ready = resolverFor(readyWith(tab));
export const canvasResolver = resolverFor(readyWith(canvasTab));

export const memoryStorage = (): { store: Map<string, string>; storage: PanelStoragePort } => {
  const store = new Map<string, string>();
  return { store, storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) } };
};

export function Viewer(): React.JSX.Element {
  useEffect(() => { viewerMounts.count += 1; }, []);
  return <div data-testid="viewer">viewer</div>;
}

/** Mutable harness shared by a test file's helpers: current width, resize trigger, React root and host. */
export const h = {
  width: 1200, observer: null as null | (() => void), root: null as unknown as Root, host: null as unknown as HTMLDivElement,
  /** What the page last told the shell, which is where the title bar's sidebar toggle comes from. */
  presentation: null as TaskPanelPresentation | null,
};

const rect = (width: number): DOMRect => ({ width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0, toJSON: () => ({}) });

class FakeResizeObserver implements ResizeObserver {
  constructor(cb: ResizeObserverCallback) {
    h.observer = () => cb([{ target: document.body, contentRect: rect(h.width), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] }], this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Installs the per-test DOM, layout and teardown hooks. Call once at the top of a test file. */
export function useTaskPageHarness(): void {
  beforeEach(() => {
    h.width = 1200;
    h.presentation = null;
    chatMounts.count = 0;
    viewerMounts.count = 0;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => rect(h.width));
    h.host = document.createElement('div');
    document.body.append(h.host);
    h.root = createRoot(h.host);
  });
  afterEach(() => { act(() => h.root.unmount()); h.host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
}

export function props(extra: Partial<TaskPageProps> = {}): TaskPageProps {
  return {
    purpose: 'personal', accountId: 'acct', conversationId: 'chat-1', worktreePath: null, bottomInset: 0, resolver: ready,
    storage: { getItem: () => null, setItem: () => undefined },
    onViewChanges: () => undefined, onReviewChanges: () => undefined, onReconnect: async () => undefined, onStartNewChat: () => undefined, onStateChange: () => undefined,
    onPresentationChange: (presentation) => { h.presentation = presentation; },
    renderViewer: () => <Viewer />, ...extra,
  };
}
export const render = async (p: TaskPageProps): Promise<void> => { await act(async () => { h.root.render(<TaskPage {...p} />); }); };
export const click = async (label: string): Promise<void> => {
  await act(async () => { [...h.host.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!.click(); });
};
/** The title bar's right toggle: shows the sidebar, or hides it. */
export const toggleSidebar = async (): Promise<void> => { await act(async () => { h.presentation!.sidebar!.toggle(); }); };
export const resize = async (width: number): Promise<void> => { h.width = width; await act(async () => { h.observer?.(); }); };
export const remount = async (): Promise<void> => { await act(async () => h.root.unmount()); h.root = createRoot(h.host); };
export const tabs = (): NodeListOf<Element> => h.host.querySelectorAll('[role="tab"]');
export const textarea = (): HTMLTextAreaElement => h.host.querySelector('textarea')!;
const mountedPanel = (): Element | null => h.host.querySelector('aside[aria-label="Bot viewer"]');
/** The panel a person can see: mounted and not inside a hidden wrapper. */
export const panel = (): Element | null => { const a = mountedPanel(); return a && !a.closest('[hidden]') ? a : null; };
/** The panel while a resource viewer (not the sidebar overview) is what it shows. */
export const viewerPanel = (): Element | null => { const p = panel(); return p && p.querySelector('[data-resource-viewer]') ? p : null; };
export const chat = (): Element => h.host.querySelector('[data-testid="chat"]')!;
export const viewer = (): Element | null => h.host.querySelector('[data-testid="viewer"]');
