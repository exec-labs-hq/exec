import type { Dispatch, SetStateAction } from 'react';
import type { ConversationListItem } from '../../../../../entities/harness/model/conversation.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../../../entities/workspace-tab/model/state.js';
import type { CanvasWorkspaceTab, MarkdownWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import type { TerminalPromptAgent } from '../../../../terminal/public.js';
import type { WorkspaceSplit, WorkspaceRailVisibility } from '../../../../workspace/public.js';
import type { ComposerClearance } from '../../hooks/useComposerClearance.js';
import type { PromptDestinationOptions } from '../../model/prompt-destination.js';
import type { WorkspaceComposerDockInsets } from './workspace-composer-layout.js';

export interface WorkspaceComposerDestinationStatePort {
  activeTaskConversationId: string | null;
  activeThreadId: string | null;
  activeWorkspaceTab: WorkspaceTab | null;
  conversationsVersion: number;
  hasActiveThread: boolean;
  hasWorkspaceSplit: boolean;
  isLive: boolean;
  physicalLeftWorkspaceTab: WorkspaceTab | null;
  pinnedDocumentTabId: string | null;
  pinnedTerminalTabId: string | null;
  pinnedCanvasTabId: string | null;
  isCanvasFocused: (tabId: string) => boolean;
  primaryWorkspaceTab: WorkspaceTab | null;
  split: { side: 'left' | 'right' } | null;
  splitWorkspaceTab: WorkspaceTab | null;
  splitContainerWidth: number;
  splitLeftWidth: number | null;
  untitledConversationTitle: string;
  workspaceTabs: WorkspaceTabsState;
}

export interface WorkspaceComposerDestinationActionsPort {
  createConversation: () => void;
  openSavedConversation: (item: ConversationListItem) => Promise<boolean>;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setPinnedDocumentTabId: (tabId: string | null) => void;
  setPinnedTerminalTabId: (tabId: string | null) => void;
  setPinnedCanvasTabId: (tabId: string | null) => void;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

export interface WorkspaceComposerDestination {
  activateWorkspaceTab: (id: string) => void;
  activeFilePath: string | undefined;
  composerClearance: ComposerClearance;
  composerDockInsets: WorkspaceComposerDockInsets | null;
  composerDockRef: React.RefObject<HTMLDivElement | null>;
  composerOwnerTab: WorkspaceTab | null;
  promptDestination: PromptDestinationOptions | undefined;
  promptDocument: MarkdownWorkspaceTab | null;
  promptCanvas: CanvasWorkspaceTab | null;
  /** False while a terminal agent drives the worktree: the Canvas then offers no way to prompt the chat. */
  canvasPromptEnabled: boolean;
  pinCanvas: (tabId: string) => void;
  releaseCanvasPin: () => void;
  isCanvasFocused: (tabId: string) => boolean;
  promptTerminalAgents: readonly TerminalPromptAgent[];
}

