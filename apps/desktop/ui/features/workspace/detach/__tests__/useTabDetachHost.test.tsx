import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';

const native = vi.hoisted(() => ({ open: vi.fn(), requestReturn: vi.fn(), handlers: new Map<string, (payload: { tabId: string }) => void>() }));
vi.mock('../../../../platform/tauri/studio/popout.js', () => ({
  studioPopoutOpen: native.open, studioPopoutRequestReturn: native.requestReturn,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: { tabId: string }) => void) => {
    native.handlers.set(name, handler);
    return () => native.handlers.delete(name);
  }),
}));

const terminals = vi.hoisted(() => ({ capture: vi.fn(), keep: vi.fn(), adopt: vi.fn() }));
vi.mock('../../../terminal/public.js', () => ({
  captureTerminalHandoff: terminals.capture, keepTerminalOnRelease: terminals.keep, adoptTerminalHandoff: terminals.adopt,
}));

import { readStash, writeStash } from '../model.js';
import { resetSweepForTests, TERMINAL_NOT_RUNNING, useTabDetachHost } from '../useTabDetachHost.js';

const markdown = (extra: Record<string, unknown> = {}) => ({
  id: 'm1', kind: 'markdown', title: 'Notes', path: '/w/notes.md', content: 'saved', savedContent: 'saved', ...extra,
}) as unknown as WorkspaceTab;
const terminal = { id: 't1', kind: 'terminal', title: 'sh', threadId: 'th', slotId: 'sl' } as unknown as WorkspaceTab;
const handoff = { wireId: 'pty-1', screen: 'hi', offset: 2 };
const key = (tab: WorkspaceTab | undefined) => tab?.detachedWindow;
const fire = (tabId: string) => act(() => native.handlers.get('studio://popout-returned')!({ tabId }));

const onError = vi.fn();
let host: HTMLDivElement;
let root: Root;
let state: WorkspaceTabsState;
let setState: (next: WorkspaceTabsState) => void;
let api: ReturnType<typeof useTabDetachHost>;
const byThread: { current: Record<string, WorkspaceTabsState> } = { current: {} };
const updateThreadTabs = vi.fn((threadId: string, update: (s: WorkspaceTabsState) => WorkspaceTabsState) => {
  const current = byThread.current[threadId];
  if (current) byThread.current[threadId] = update(current);
});

function Harness({ initial }: { initial: WorkspaceTab[] }) {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: initial, activeId: initial[0]?.id ?? '' });
  const ref = useRef(tabs);
  state = tabs;
  ref.current = tabs;
  setState = (next) => { ref.current = next; setTabs(next); };
  api = useTabDetachHost({
    setWorkspaceTabs: setTabs, workspaceTabsRef: ref, workspaceTabsByThreadRef: byThread,
    updateThreadTabs, tabs: tabs.tabs, worktreePath: '/w', onError,
  });
  return null;
}

async function mount(initial: WorkspaceTab[]) {
  await act(async () => root.render(<Harness initial={initial} />));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  byThread.current = {};
  vi.clearAllMocks();
  native.handlers.clear();
  native.open.mockResolvedValue(undefined);
  native.requestReturn.mockResolvedValue(undefined);
  resetSweepForTests();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => act(async () => root.unmount()));

describe('useTabDetachHost', () => {
  it('marks the tab, stashes it and opens one window, even on a double click', async () => {
    await mount([markdown()]);
    await act(async () => { await Promise.all([api.detachTab('m1'), api.detachTab('m1')]); });
    expect(native.open).toHaveBeenCalledTimes(1);
    const id = key(state.tabs[0])!;
    expect(id).toMatch(/^tab-[0-9a-f]{12}$/);
    expect(readStash(id)?.tab.id).toBe('m1');
    expect(native.open).toHaveBeenCalledWith(id, expect.stringContaining('"view":"tab"'));
  });

  it('rolls back and says so when the window cannot open', async () => {
    native.open.mockRejectedValue(new Error('no'));
    await mount([markdown()]);
    await act(async () => { await api.detachTab('m1'); });
    expect(key(state.tabs[0])).toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
    expect(localStorage.length).toBe(0);
  });

  it('says so and leaves the tab alone when the stash cannot be written', async () => {
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await mount([markdown()]);
    await act(async () => { await api.detachTab('m1'); });
    setItem.mockRestore();
    expect(key(state.tabs[0])).toBeUndefined();
    expect(native.open).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
  });

  it('merges a document back from its window and clears the mark', async () => {
    await mount([markdown()]);
    await act(async () => { await api.detachTab('m1'); });
    const id = key(state.tabs[0])!;
    writeStash(id, { tab: markdown({ content: 'edited' }), worktreePath: '/w' });
    fire(id);
    expect((state.tabs[0] as unknown as { content: string }).content).toBe('edited');
    expect(key(state.tabs[0])).toBeUndefined();
    expect(readStash(id)).toBeNull();
  });

  it('takes a chat\'s new name and model back from its window, keeping its place in the strip', async () => {
    const chat = { id: 'c1', kind: 'chat', title: 'Chat', sessionId: 's1', harnessId: 'h', selectedModelId: 'a', threadId: 't', pinned: true } as unknown as WorkspaceTab;
    await mount([chat]);
    await act(async () => { await api.detachTab('c1'); });
    const id = key(state.tabs[0])!;
    writeStash(id, { tab: { ...chat, title: 'Fix the build', selectedModelId: 'b', pinned: false } as unknown as WorkspaceTab, worktreePath: '/w' });
    fire(id);
    expect(state.tabs[0]).toMatchObject({ id: 'c1', title: 'Fix the build', selectedModelId: 'b', pinned: true });
    expect(key(state.tabs[0])).toBeUndefined();
  });

  it('keeps a terminal as its owner has it and ignores keys it does not hold', async () => {
    await mount([terminal]);
    await act(async () => { await api.detachTab('t1'); });
    const id = key(state.tabs[0])!;
    fire('tab-000000000000');
    expect(key(state.tabs[0])).toBe(id);
    fire(id);
    expect(key(state.tabs[0])).toBeUndefined();
  });

  it('applies a return that arrives while another thread is showing, once its tab is back', async () => {
    await mount([markdown()]);
    await act(async () => { await api.detachTab('m1'); });
    const away = state;
    const id = key(away.tabs[0])!;
    act(() => setState({ tabs: [], activeId: '' }));
    writeStash(id, { tab: markdown({ content: 'edited' }), worktreePath: '/w' });
    fire(id);
    expect(readStash(id)).not.toBeNull();
    act(() => setState(away));
    expect((state.tabs[0] as unknown as { content: string }).content).toBe('edited');
    expect(key(state.tabs[0])).toBeUndefined();
    expect(readStash(id)).toBeNull();
  });

  it('asks the window to come back, and reports when it cannot', async () => {
    await mount([markdown()]);
    await act(async () => { await api.returnTab('tab-bbbbbbbbbbbb'); });
    expect(native.requestReturn).toHaveBeenCalledWith('tab-bbbbbbbbbbbb');
    native.requestReturn.mockRejectedValue(new Error('x'));
    await act(async () => { await api.returnTab('tab-bbbbbbbbbbbb'); });
    expect(onError).toHaveBeenCalledOnce();
  });

  describe('terminals', () => {
    it('hands the running process to the new window, and releases the console only after it opened', async () => {
      terminals.capture.mockResolvedValue(handoff);
      await mount([terminal]);
      await act(async () => { await api.detachTab('t1'); });
      const id = key(state.tabs[0])!;
      expect(readStash(id)?.terminal).toEqual(handoff);
      expect(terminals.keep).toHaveBeenCalledWith('th', 'sl');
      expect(native.open.mock.invocationCallOrder[0]).toBeLessThan(terminals.keep.mock.invocationCallOrder[0]!);
    });

    it('does not open a window for a terminal that is not running', async () => {
      terminals.capture.mockResolvedValue(null);
      await mount([terminal]);
      await act(async () => { await api.detachTab('t1'); });
      expect(native.open).not.toHaveBeenCalled();
      expect(key(state.tabs[0])).toBeUndefined();
      expect(onError).toHaveBeenCalledWith(TERMINAL_NOT_RUNNING);
    });

    it('leaves the process with the console when the window cannot open', async () => {
      terminals.capture.mockResolvedValue(handoff);
      native.open.mockRejectedValue(new Error('no'));
      await mount([terminal]);
      await act(async () => { await api.detachTab('t1'); });
      expect(terminals.keep).not.toHaveBeenCalled();
      expect(key(state.tabs[0])).toBeUndefined();
      expect(localStorage.length).toBe(0);
    });

    it('adopts the process the window hands back before the tab is shown again', async () => {
      terminals.capture.mockResolvedValue(handoff);
      await mount([terminal]);
      await act(async () => { await api.detachTab('t1'); });
      const id = key(state.tabs[0])!;
      writeStash(id, { tab: terminal, worktreePath: '/w', terminal: { wireId: 'pty-1', screen: 'later', offset: 8 } });
      fire(id);
      expect(terminals.adopt).toHaveBeenCalledWith('th', 'sl', { wireId: 'pty-1', screen: 'later', offset: 8 });
      expect(key(state.tabs[0])).toBeUndefined();
    });
    it('settles a return against its background thread immediately so its terminal rejoins while another thread is on screen', async () => {
      terminals.capture.mockResolvedValue(handoff);
      await mount([terminal]);
      await act(async () => { await api.detachTab('t1'); });
      const id = key(state.tabs[0])!;
      byThread.current.th = state;
      act(() => setState({ tabs: [], activeId: '' }));
      writeStash(id, { tab: terminal, worktreePath: '/w', terminal: { wireId: 'pty-1', screen: 'bg', offset: 12 } });
      fire(id);
      expect(terminals.adopt).toHaveBeenCalledWith('th', 'sl', { wireId: 'pty-1', screen: 'bg', offset: 12 });
      expect(updateThreadTabs).toHaveBeenCalledWith('th', expect.any(Function));
      expect(key(byThread.current.th?.tabs[0])).toBeUndefined();
      expect((byThread.current.th?.tabs[0] as unknown as { startOnRetain?: boolean }).startOnRetain).toBe(true);
      expect(readStash(id)).toBeNull();
    });
  });
});
