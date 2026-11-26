import { expect, test, vi } from 'vitest';
import { selectWorkspaceLayout, type WorkspaceSplit } from '../../../../features/workspace/public.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { ConsoleWorkspaceCanvasRegion } from '../ConsoleWorkspaceCanvasRegion.js';

const chatTab: WorkspaceTab = {
  id: 'chat-1', kind: 'chat', title: 'Chat', sessionId: null, threadId: 'thread-1', harnessId: 'codex', selectedModelId: null,
};
const editorTab: WorkspaceTab = {
  id: 'editor-1', kind: 'canvas', surface: 'editor', title: 'Launch Video', projectId: 'cp_vid', slug: 'launch', threadId: 'thread-1', pageId: null,
};
const canvasTab: WorkspaceTab = {
  id: 'canvas-1', kind: 'canvas', title: 'Poster Canvas', projectId: 'cp_can', slug: 'poster', threadId: 'thread-1', pageId: null,
};

test('switching between an Editor tab and a Design Canvas tab keeps both attached in the split without clobbering primary activeId', () => {
  let tabsState: WorkspaceTabsState = { tabs: [chatTab, editorTab, canvasTab], activeId: 'chat-1' };
  let splitState: WorkspaceSplit | null = { tabId: 'editor-1', side: 'right', group: 'canvas' };
  const pinCanvas = vi.fn();
  const releaseCanvasPin = vi.fn();
  const activateWorkspaceTab = vi.fn((id: string) => { tabsState = { ...tabsState, activeId: id }; });
  const setWorkspaceSplit = vi.fn((next: WorkspaceSplit | null | ((cur: WorkspaceSplit | null) => WorkspaceSplit | null)) => {
    splitState = typeof next === 'function' ? next(splitState) : next;
  });

  let capturedEditorActivate: ((id: string) => void) | undefined;
  let capturedSplitActivate: ((id: string) => void) | undefined;

  const stripEdges: Record<string, unknown> = {};

  const renderScene = () => {
    const layout = selectWorkspaceLayout(tabsState, splitState);
    return ConsoleWorkspaceCanvasRegion({
      ports: {
        conversation: { pinCanvas, releaseCanvasPin, activateWorkspaceTab },
        render: {
          renderWorkspaceTabStrip: (_tabs: WorkspaceTab[], activeId: string, allowNewChat?: boolean, onActivate?: (id: string) => void, edge?: unknown) => {
            stripEdges[allowNewChat ? 'primary' : 'secondary'] = edge;
            if (activeId === 'editor-1' && allowNewChat) capturedEditorActivate = onActivate;
            if (!allowNewChat && onActivate) capturedSplitActivate = onActivate;
            return null;
          },
          renderWorkspaceTabContent: () => null,
        },
        root: { routeState: { isLive: true }, taskRuntimeState: { activeTaskConversationId: null } },
        workspace: {
          ...layout,
          activeThread: { id: 'thread-1', branch: 'main' },
          activeRepository: { name: 'vox' },
          workspaceTabs: tabsState,
          workspaceTabsRef: { current: tabsState },
          workspaceSplit: splitState,
          setWorkspaceTabs: vi.fn(),
          setWorkspaceSplit,
          effectiveLeftWidth: 380,
          bounds: { min: 240, max: 800 },
          chatMinWidth: null,
          isResizable: true,
          containerRef: { current: null },
          requestResize: vi.fn(),
        },
      } as never,
    });
  };

  // Start on Editor: full-width editor slot is active with primary chat-1 preserved.
  const initialScene = renderScene();
  expect(initialScene.props.editor?.id).toBe('editor-1');
  initialScene.props.editor.renderTabStrip();
  expect(capturedEditorActivate).toBeTypeOf('function');

  // Switch from Editor tab to Design Canvas tab: split stays attached, activeId remains chat-1!
  capturedEditorActivate!('canvas-1');
  expect(splitState).toEqual({ tabId: 'canvas-1', side: 'right', group: 'canvas' });
  expect(tabsState.activeId).toBe('chat-1');
  expect(activateWorkspaceTab).not.toHaveBeenCalled();
  expect(pinCanvas).toHaveBeenLastCalledWith('canvas-1');

  // Render on Design Canvas: split view shows both editor-1 and canvas-1 in secondary strip alongside chat-1.
  const canvasScene = renderScene();
  expect(canvasScene.props.editor).toBeUndefined();
  expect(canvasScene.props.split?.primary.id).toBe('chat-1');
  expect(canvasScene.props.split?.secondary.id).toBe('canvas-1');
  canvasScene.props.split.secondary.renderTabStrip();
  canvasScene.props.split.primary.renderTabStrip();
  // A right split: the primary strip owns the window's left edge, the secondary the right edge.
  expect(stripEdges).toEqual({ primary: 'left', secondary: 'right' });

  // Switch back from Design Canvas to Editor tab: returns cleanly to Editor with chat-1 still primary.
  capturedSplitActivate!('editor-1');
  expect(splitState).toEqual({ tabId: 'editor-1', side: 'right', group: 'canvas' });
  expect(tabsState.activeId).toBe('chat-1');
  expect(pinCanvas).toHaveBeenLastCalledWith('editor-1');
  const returnedScene = renderScene();
  expect(returnedScene.props.editor?.id).toBe('editor-1');

  // Selecting the primary chat tab from the Editor strip exits the split and activates chat-1.
  returnedScene.props.editor.renderTabStrip();
  capturedEditorActivate!('chat-1');
  expect(splitState).toBeNull();
  expect(activateWorkspaceTab).toHaveBeenCalledExactlyOnceWith('chat-1');
});
