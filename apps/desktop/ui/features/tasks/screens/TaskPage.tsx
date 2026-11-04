import { useCallback, useEffect, useRef } from 'react';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';

import { LiveTaskChat, type LiveTaskChatProps } from '../components/LiveTaskChat.js';
import { ResourcePanelDivider } from '../components/ResourcePanelDivider.js';
import { TaskResourceScope } from '../components/TaskResourceScope.js';
import type { PanelCloseGuard, PanelInventoryPort, PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import { computePanelLayout } from '../model/resource-panel-geometry.js';
import type { PanelStoragePort } from '../model/resource-panel-storage.js';
import { useMeasuredWidth } from '../runtime/useMeasuredWidth.js';
import { useTaskResourcePanel } from '../runtime/useTaskResourcePanel.js';
import { useTaskBrowserPages } from '../runtime/useTaskBrowserPages.js';
import { TaskResourceSurface, type TaskViewerContext } from './TaskResourceSurface.js';
import type { PanelEntry } from '../model/resource-panel-types.js';

/** What the single composer needs from the page: space to clear, or to hide while resources replace chat. */
export interface TaskPanelPresentation {
  readonly hideComposer: boolean;
  readonly composerRightInset: number;
}
export const CLOSED_PANEL_PRESENTATION: TaskPanelPresentation = { hideComposer: false, composerRightInset: 0 };

export interface TaskPageProps extends Omit<LiveTaskChatProps, 'onOpenResource' | 'onResultsObserved'> {
  /** Null before sign-in settles. View state is then not persisted. */
  accountId: string | null;
  isVisible?: boolean;
  storage?: PanelStoragePort | null;
  resolver?: PanelResourceResolverPort;
  closeGuard?: PanelCloseGuard;
  inventory?: PanelInventoryPort;
  /** Called when an explicit Open reveals the viewer, so the host can give it the whole workspace (hide both rails). */
  onViewerOpened?: () => void;
  renderViewer: (entry: PanelEntry, context: TaskViewerContext) => React.ReactNode;
  onPresentationChange?: (presentation: TaskPanelPresentation) => void;
}

function browserStorage(): PanelStoragePort | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

/** A different account or chat is a new host, so previous references are gone immediately. */
export function TaskPage(props: TaskPageProps): React.JSX.Element {
  if (props.purpose !== 'personal') return <LiveTaskChat {...props} />;
  return <TaskPageHost key={`${props.accountId ?? 'none'}:${props.conversationId}`} {...props} />;
}

function TaskPageHost({
  accountId, isVisible = true, storage, resolver, closeGuard, inventory, onViewerOpened, renderViewer, onPresentationChange, ...chat
}: TaskPageProps): React.JSX.Element {
  const regionRef = useRef<HTMLDivElement>(null);
  const contentWidth = useMeasuredWidth(regionRef);
  const defaultStorage = useRef<PanelStoragePort | null | undefined>(undefined);
  if (storage === undefined && defaultStorage.current === undefined) defaultStorage.current = browserStorage();
  // The real close lifecycle (Canvas, Artifact) registers once the panel scope mounts.
  const guard = useRef<PanelCloseGuard | null>(null);
  const revealed = useRef(false);
  const setGuard = useCallback((next: PanelCloseGuard) => { guard.current = next; }, []);
  const routeClose = useCallback(async (tab: WorkspaceTab) => (guard.current ? guard.current(tab) : closeGuard ? closeGuard(tab) : true), [closeGuard]);
  const rawController = useTaskResourcePanel({
    accountId, conversationId: chat.conversationId, storage: storage === undefined ? defaultStorage.current ?? null : storage, resolver, closeGuard: routeClose,
  });
  const { state } = rawController;
  useTaskBrowserPages(state.entries);
  const openResource = useCallback((request: Parameters<typeof rawController.openResource>[0]) => {
    rawController.openResource(request);
    // Only an open for this chat reveals the viewer; a foreign request is ignored by the controller.
    if (request.conversationId === chat.conversationId) { revealed.current = true; onViewerOpened?.(); }
  }, [rawController.openResource, chat.conversationId, onViewerOpened]);
  const showFiles = useCallback(() => { rawController.show(); revealed.current = true; onViewerOpened?.(); }, [rawController.show, onViewerOpened]);
  const controller = { ...rawController, openResource };
  const layout = computePanelLayout(contentWidth, state.preferredWidth);
  const open = state.open;
  const replace = open && layout.mode === 'replace';
  const composerRightInset = open && layout.mode === 'docked' ? layout.panelWidth + 1 : 0;

  useEffect(() => {
    if (!open || !isVisible) { revealed.current = false; return; }
    if (!revealed.current) { revealed.current = true; onViewerOpened?.(); }
  }, [open, isVisible, onViewerOpened]);

  useEffect(() => {
    onPresentationChange?.({ hideComposer: replace, composerRightInset });
  }, [onPresentationChange, replace, composerRightInset]);
  useEffect(() => () => onPresentationChange?.(CLOSED_PANEL_PRESENTATION), [onPresentationChange]);

  // Once shown, the panel stays mounted while hidden so editor buffers and viewer state survive, and
  // viewers get an explicit isVisible=false instead of being unmounted.
  const shown = useRef(false);
  if (open) shown.current = true;

  return (
    <div ref={regionRef} className="relative flex h-full min-h-0 min-w-0">
      {/* Hidden, never unmounted: draft, caret and scroll survive the replace presentation. */}
      <div hidden={replace} className="relative min-h-0 min-w-0 flex-1">
        <LiveTaskChat {...chat} onOpenResource={openResource} onResultsObserved={controller.observeResults} />
        {!open && (
          <button type="button" onClick={showFiles}
            className="absolute right-3 top-2 z-10 flex h-7 items-center gap-1.5 rounded-sm border border-border bg-background px-2 type-caption text-muted-foreground interactive-surface focus-visible:ring-2 focus-visible:ring-ring">
            Files{state.entries.length > 0 && <span className="text-foreground">{state.entries.length}</span>}
          </button>
        )}
      </div>
      {open && layout.mode === 'docked' && <ResourcePanelDivider panelWidth={layout.panelWidth} onResize={controller.setWidth} />}
      {shown.current && (
        <div hidden={!open} className="flex min-h-0 min-w-0 shrink-0" style={layout.mode === 'docked' ? { width: layout.panelWidth } : { flex: '1 1 0%' }}>
          <TaskResourceScope controller={controller} accountId={accountId} conversationId={chat.conversationId}>
            <TaskResourceSurface controller={controller} conversationId={chat.conversationId} mode={layout.mode} visible={isVisible && open} otherClose={closeGuard} inventoryPort={inventory}
              onGuard={setGuard} renderViewer={renderViewer} />
          </TaskResourceScope>
        </div>
      )}
    </div>
  );
}
