import type { ReactNode } from 'react';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { CanvasChromeProps } from './chrome.js';
import type { SaveOutcome } from '../runtime/workspace-naming.js';

/**
 * How the video editor reaches its preview tab. Omitted where the owner has no tab strip (an editor that
 * is in its own window), and the timeline then offers no such action.
 */
export interface CanvasPreviewPort {
  /** A preview tab for this video exists, shown or not. */
  open: boolean;
  /** The window holding that tab while it is detached; the editor then yields its own player. */
  windowKey: string | null;
  onOpen: () => void;
  /** Brings the detached preview back into the workspace. */
  onReturn: () => void;
}

/** What every pane of a project shares, whichever surface (canvas or editor) it shows. */
interface StudioPaneProps {
  tab: CanvasWorkspaceTab;
  /** Space the owner's floating prompt takes at the bottom of the pane. */
  bottomInset: number;
  isVisible?: boolean;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  isFocused: () => boolean;
  /** Optional owner ports; a surface whose owner has not connected them omits every control that would call them. */
  onFocusPrompt?: CanvasChromeProps['onFocusPrompt'];
  onCompose?: CanvasChromeProps['onCompose'];
  onOpenCanvas?: CanvasChromeProps['onOpenCanvas'];
}

export interface CanvasViewProps extends StudioPaneProps {
  /** Moves this canvas into its own window. Omitted where the owner has no window to offer (the window itself). */
  onOpenWindow?: CanvasChromeProps['onOpenWindow'];
}

export interface EditorViewProps extends StudioPaneProps {
  preview?: CanvasPreviewPort;
}
export interface CanvasTabChange {
  tabId: string;
  title?: string;
  pageId?: string | null;
  /** A saved draft is retargeted to its folder in `canvases/` and stops being a draft. */
  slug?: string;
  draft?: boolean;
}
export interface StudioWorkspaceProviderProps {
  tabs: readonly CanvasWorkspaceTab[];
  accountKey: string;
  lifetimeKey: string;
  onTabChange: (change: CanvasTabChange) => void;
  children: ReactNode;
}
export interface CanvasTabCommands {
  createCanvasTab: () => Promise<string | null>;
  /** A new unsaved video project, opened in the editor tab. */
  createEditorTab: () => Promise<string | null>;
  openCanvasTab: (slug: string, expectedProjectId?: string, isCurrent?: () => boolean, draft?: boolean, surface?: 'editor') => Promise<string | null>;
  /** Moves the canvas into its own window; the tab stays in the workspace, marked detached. */
  popOutCanvasTab: (tabId: string) => Promise<void>;
  /** Asks the canvas window to settle and return the canvas to its workspace tab. */
  returnCanvasTab: (tabId: string) => Promise<void>;
  renameCanvasTab: (tabId: string, title: string) => Promise<void>;
  closeCanvasTab: (tabId: string) => Promise<boolean>;
  /** A close completion may remove its tab only until an explicit Open readmits that project. */
  captureCanvasTabClose: (tabId: string) => () => boolean;
  /** Asks whether to Save or Ignore an unsaved canvas. Cancel and failed operations leave it open. */
  /** Saves an unsaved canvas into the project and keeps its tab open; `needs-name` saves nothing and asks its title for a name. */
  saveCanvasDraft: (tabId: string) => Promise<SaveOutcome>;
  closeCanvasDraft: (tabId: string) => Promise<'closed' | 'cancelled' | 'failed'>;
  settleCanvasThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
}
