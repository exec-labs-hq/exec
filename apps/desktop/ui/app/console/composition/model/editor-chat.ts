import { isEditorSurface } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import { canEmbedEditorChat } from '../../../../entities/workspace-tab/model/editor-chat.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { CanvasWorkspaceTab, ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

export interface EditorChatPresentation {
  editor: CanvasWorkspaceTab;
  chat: ChatWorkspaceTab | null;
}

function isMountedEditor(tab: WorkspaceTab | null): tab is CanvasWorkspaceTab {
  return tab?.kind === 'canvas' && isEditorSurface(tab) && !tab.detached && !tab.detachedWindow;
}

export function selectEditorChat(layout: {
  hasWorkspaceSplit: boolean;
  activeWorkspaceTab: WorkspaceTab | null;
  primaryWorkspaceTab: WorkspaceTab | null;
  splitWorkspaceTab: WorkspaceTab | null;
}): EditorChatPresentation | null {
  if (!layout.hasWorkspaceSplit) {
    return isMountedEditor(layout.activeWorkspaceTab) ? { editor: layout.activeWorkspaceTab, chat: null } : null;
  }
  const { primaryWorkspaceTab: primary, splitWorkspaceTab: secondary } = layout;
  const editor = isMountedEditor(secondary) ? secondary : isMountedEditor(primary) ? primary : null;
  const chat = editor === secondary ? primary : secondary;
  if (!editor || !canEmbedEditorChat(chat, editor.threadId)) return null;
  return { editor, chat };
}
