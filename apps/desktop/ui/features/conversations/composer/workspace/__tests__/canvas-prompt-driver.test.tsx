import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceTab } from '../../../../../entities/workspace-tab/model/state.js';
import { useCanvasPromptDestination } from '../useCanvasPromptDestination.js';
import type { WorkspaceComposerDestinationActionsPort, WorkspaceComposerDestinationStatePort } from '../model/destination-ports.js';

const canvas = { id: 'canvas-1', kind: 'canvas', title: 'Untitled canvas', threadId: 't1', projectId: 'cp_1' } as unknown as WorkspaceTab;
const agent = { id: 'term-1', kind: 'terminal', title: 'Antigravity', threadId: 't1', slotId: 's', launch: { kind: 'agent', agentId: 'a', agentName: 'A', icon: 'x' } } as unknown as WorkspaceTab;
const chat = { id: 'chat-1', kind: 'chat', title: 'Chat', threadId: 't1', sessionId: 's1', harnessId: 'codex', selectedModelId: null } as unknown as WorkspaceTab;

const actions = () => ({
  setPinnedDocumentTabId: vi.fn(), setPinnedTerminalTabId: vi.fn(), setPinnedCanvasTabId: vi.fn(),
  setWorkspaceSplit: vi.fn(), setWorkspaceRailVisibility: vi.fn(),
}) as unknown as WorkspaceComposerDestinationActionsPort;

function mount(tabs: WorkspaceTab[], centre: (WorkspaceTab | null)[] = [], port = actions()) {
  let seen!: ReturnType<typeof useCanvasPromptDestination>;
  function Probe() {
    seen = useCanvasPromptDestination(
      { workspaceTabs: { tabs }, activeThreadId: 't1', pinnedCanvasTabId: canvas.id } as unknown as WorkspaceComposerDestinationStatePort,
      port,
      centre,
    );
    return null;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(<Probe />));
  return { seen: () => seen, port, unmount: () => act(() => root.unmount()) };
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; });

// Regression: a canvas opened beside a terminal agent showed the chat dock under the canvas.
// Also: switching the pane beside it from a started chat to a terminal agent left the dock on the canvas.
it('a pinned canvas takes no prompt target while a terminal agent drives', () => {
  const view = mount([agent, canvas], [agent, canvas]);
  cleanup = view.unmount;
  expect(view.seen().terminalDriven).toBe(true);
  expect(view.seen().promptCanvas).toBeNull();
});

it('pinning still places the canvas beside the terminal', () => {
  const view = mount([agent, canvas], [agent]);
  cleanup = view.unmount;
  act(() => view.seen().pinCanvas(canvas.id));
  expect(view.port.setPinnedCanvasTabId).toHaveBeenCalledWith(canvas.id);
  expect(view.port.setWorkspaceSplit).toHaveBeenCalledWith({ tabId: canvas.id, side: 'right', group: 'canvas' });
});

it('a pinned canvas still owns the prompt for a chat-driven worktree', () => {
  for (const [tabs, centre] of [[[canvas], []], [[agent, chat, canvas], [chat]]] as const) {
    const view = mount([...tabs], [...centre]);
    expect(view.seen().terminalDriven).toBe(false);
    expect(view.seen().promptCanvas?.id).toBe(canvas.id);
    view.unmount();
  }
});

it('switching the pane beside the canvas from a started chat to a terminal agent drops the dock', () => {
  const tabs = [chat, agent, canvas];
  const beside = mount(tabs, [chat, canvas]);
  expect(beside.seen().promptCanvas?.id).toBe(canvas.id);
  beside.unmount();
  const switched = mount(tabs, [agent, canvas]);
  cleanup = switched.unmount;
  expect(switched.seen().promptCanvas).toBeNull();
});
