import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { useOptionalOrchestration } from '../../orchestration/public.js';
import { useSavedCanvasRefresh } from '../../studio/public.js';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LiveTaskChat, type LiveTaskChatProps } from '../components/LiveTaskChat.js';
import { ResourcePanelDivider } from '../components/ResourcePanelDivider.js';
import { PersonalBotHeader, type PersonalBotBinding } from '../components/PersonalBotHeader.js';
import { TaskResourceScope } from '../components/TaskResourceScope.js';
import type { PanelCloseGuard, PanelInventoryPort, PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import { EMPTY_OVERVIEW, overviewKey, type PersonalOverview } from '../model/personal-overview.js';
import { computePanelLayout } from '../model/resource-panel-geometry.js';
import type { PanelStoragePort } from '../model/resource-panel-storage.js';
import { useMeasuredWidth } from '../runtime/useMeasuredWidth.js';
import { useTaskResourcePanel } from '../runtime/useTaskResourcePanel.js';
import { useTaskBrowserPages } from '../runtime/useTaskBrowserPages.js';
import { usePersonalBotIdentity } from '../runtime/usePersonalBotIdentity.js';
import { TaskResourceSurface, type TaskViewerContext } from './TaskResourceSurface.js';
import { useTaskAgentCanvas } from '../runtime/useTaskAgentCanvas.js';
import { useTaskResourceCreation } from '../runtime/useTaskResourceCreation.js';
import type { PanelEntry } from '../model/resource-panel-types.js';

/**
 * What the shell needs from the page: space for the single composer to clear (or to hide while resources
 * replace chat), and the sidebar toggle for the title bar. `sidebar` is null when no task sidebar exists.
 */
export interface TaskPanelPresentation {
  readonly hideComposer: boolean;
  readonly composerRightInset: number;
  readonly sidebar: { readonly open: boolean; readonly toggle: () => void } | null;
  readonly canvas?: { accountId: string | null; conversationId: string; projectId: string; title: string; draft: boolean };
}
export const CLOSED_PANEL_PRESENTATION: TaskPanelPresentation = { hideComposer: false, composerRightInset: 0, sidebar: null };

export interface TaskPageProps extends Omit<LiveTaskChatProps, 'rightInset' | 'onOpenResource' | 'onResultsObserved' | 'onOverviewObserved' | 'focusWorkerId' | 'onWorkerFocused'> {
  /** Null before sign-in settles. View state is then not persisted. */
  accountId: string | null;
  isVisible?: boolean;
  storage?: PanelStoragePort | null;
  resolver?: PanelResourceResolverPort;
  closeGuard?: PanelCloseGuard;
  inventory?: PanelInventoryPort;
  canvasScope?: { threadId: string; writable: boolean };
  /** Called when an explicit Open reveals the viewer, so the host can give it the whole workspace (hide both rails). */
  onViewerOpened?: () => void;
  renderViewer: (entry: PanelEntry, context: TaskViewerContext) => React.ReactNode;
  onPresentationChange?: (presentation: TaskPanelPresentation) => void;
  /** Optional supplied identity; otherwise the active personal identity is resolved through native. */
  botIdentity?: PersonalBotBinding | null;
  identityRevision?: string;
  onIdentitySaved?: () => void;
  onTalk?: () => void;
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
  accountId, isVisible = true, storage, resolver, closeGuard, inventory, canvasScope, onViewerOpened, renderViewer, onPresentationChange, botIdentity, identityRevision, onIdentitySaved, onTalk, ...chat
}: TaskPageProps): React.JSX.Element {
  const resolvedIdentity = usePersonalBotIdentity(accountId, chat.conversationId, identityRevision, onIdentitySaved);
  const identityBinding = botIdentity ?? resolvedIdentity.binding;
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
  const controller = { ...rawController, openResource };
  const refreshRuns = useOptionalOrchestration()?.refresh;
  const [settledTurns, setSettledTurns] = useState(0);
  const recordMutation = useCallback(() => {
    setSettledTurns((count) => count + 1);
    void refreshRuns?.();
  }, [refreshRuns]);
  useSavedCanvasRefresh(canvasScope?.threadId, isVisible, recordMutation);
  const readOnly = Boolean(identityBinding?.readOnly || chat.initialSnapshot?.readOnly);
  const writableThread = isVisible && !readOnly && canvasScope?.writable ? canvasScope.threadId : undefined;
  useTaskAgentCanvas({ threadId: writableThread, conversationId: chat.conversationId, controller });
  const creation = useTaskResourceCreation(writableThread, controller, recordMutation);
  // With no resource selected the panel is the narrow task overview. A resource takes the wide viewer.
  const viewing = state.entries.some((entry) => entry.key === state.activeKey);
  const layout = computePanelLayout(contentWidth, state.preferredWidth, !viewing);
  const open = state.open;
  const replace = open && layout.mode === 'replace';
  // The sidebar floats over the chat's right edge, so the chat's scrollbar stays at the far right of the view.
  const floating = open && !viewing && layout.mode === 'docked';
  const hasHeader = Boolean(identityBinding || creation.actions);
  const composerRightInset = open && layout.mode === 'docked' ? layout.panelWidth + 1 : 0;

  // What the sidebar lists comes from the chat's own projection, and a new result refreshes the file list.
  const [overview, setOverview] = useState<PersonalOverview>(EMPTY_OVERVIEW);
  const observeOverview = useCallback((next: PersonalOverview) => {
    setOverview((previous) => (overviewKey(previous) === overviewKey(next) ? previous : next));
  }, []);
  const [resultsKey, setResultsKey] = useState('');
  const { observeResults: syncResults } = rawController;
  const observeResults = useCallback((results: Parameters<typeof syncResults>[0]) => {
    syncResults(results);
    setResultsKey(
      results
        .map((r) => `${r.resource.kind}:${r.resource.resourceId}:${r.resource.state}:${r.resource.version}:${r.resource.title}`)
        .sort()
        .join('|'),
    );
  }, [syncResults]);
  // Files the agent writes itself never appear as a delegated result, so each finished turn also refreshes the list.
  const { onStateChange } = chat;
  const observeState = useCallback((state: string) => {
    if (state === 'ready' || state === 'idle') setSettledTurns((count) => count + 1);
    onStateChange(state);
  }, [onStateChange]);
  const [focusWorkerId, setFocusWorkerId] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusWorkerId(null), []);

  const { show, hide, restored } = rawController;
  // A chat with no saved choice opens on its sidebar, once, when there is room beside the chat. A narrow
  // window never opens it on its own, because there it would cover the conversation.
  const decidedOpen = useRef(false);
  useEffect(() => {
    if (decidedOpen.current || contentWidth === null) return;
    decidedOpen.current = true;
    if (!restored && computePanelLayout(contentWidth, state.preferredWidth, true).mode === 'docked') show();
  }, [contentWidth, restored, show, state.preferredWidth]);
  const toggle = useCallback(() => { if (open) hide(); else show(); }, [open, show, hide]);

  // Only a selected resource takes the whole workspace. Showing the overview leaves both rails alone.
  const viewerShown = open && viewing;
  useEffect(() => {
    if (!viewerShown || !isVisible) { revealed.current = false; return; }
    if (!revealed.current) { revealed.current = true; onViewerOpened?.(); }
  }, [viewerShown, isVisible, onViewerOpened]);

  const selected = state.entries.find((entry) => entry.key === state.activeKey)?.tab;
  const [hiddenCanvas, setHiddenCanvas] = useState<string | null>(null);
  const focusCanvasComposer = (projectId: string) => {
    if (!replace) return;
    setHiddenCanvas(projectId);
    hide();
  };
  const composeCanvas = isVisible && selected?.kind === 'canvas'
    && canvasScope?.writable === true && selected.threadId === canvasScope.threadId
    && !selected.readOnly && (open || selected.projectId === hiddenCanvas) ? selected : null;
  useEffect(() => { if (open || !isVisible) setHiddenCanvas(null); }, [open, isVisible]);
  useEffect(() => {
    onPresentationChange?.({
      hideComposer: replace, composerRightInset, sidebar: isVisible ? { open, toggle } : null,
      ...(composeCanvas ? { canvas: { accountId, conversationId: chat.conversationId, projectId: composeCanvas.projectId,
        title: composeCanvas.title, draft: composeCanvas.draft === true } } : {}),
    });
  }, [onPresentationChange, replace, composerRightInset, isVisible, open, toggle, composeCanvas, accountId, chat.conversationId]);
  useEffect(() => () => onPresentationChange?.(CLOSED_PANEL_PRESENTATION), [onPresentationChange]);

  // Once shown, the panel stays mounted while hidden so editor buffers and viewer state survive, and
  // viewers get an explicit isVisible=false instead of being unmounted.
  const shown = useRef(false);
  if (open) shown.current = true;

  return (
    <div ref={regionRef} className="relative flex h-full min-h-0 min-w-0">
      {/* Keep chat state while a narrow workspace shows the viewer by itself. */}
      <div hidden={replace} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {hasHeader && <PersonalBotHeader
          binding={identityBinding ? { ...identityBinding, readOnly, onTalk } : null}
          createActions={!replace && !(open && viewing) ? creation.actions : undefined} />}
        {!botIdentity && resolvedIdentity.failed && (
          <ErrorNotice title="Couldn't load assistant identity. Try reopening this task." />
        )}
        {!open && creation.error && <ErrorNotice title={creation.error} />}
        <div className="relative min-h-0 min-w-0 flex-1">
          <LiveTaskChat {...chat} personalIdentity={identityBinding?.identity} onStateChange={observeState} rightInset={floating && layout.mode === 'docked' ? layout.panelWidth : 0} onOpenResource={openResource} onResultsObserved={observeResults}
            onOverviewObserved={observeOverview} focusWorkerId={focusWorkerId} onWorkerFocused={clearFocus} />
        </div>
      </div>
      {open && viewing && layout.mode === 'docked' && <ResourcePanelDivider panelWidth={layout.panelWidth} onResize={controller.setWidth} />}
      {shown.current && (
        <div hidden={!open} className={floating ? `pointer-events-none absolute bottom-0 right-0 z-10 flex min-h-0 min-w-0 ${hasHeader ? 'top-9' : 'top-0'}` : 'flex min-h-0 min-w-0 shrink-0'} style={layout.mode === 'docked' ? { width: layout.panelWidth } : { flex: '1 1 0%' }}>
          <TaskResourceScope controller={controller} accountId={accountId} conversationId={chat.conversationId} onMutate={recordMutation}>
            <TaskResourceSurface controller={controller} conversationId={chat.conversationId} mode={layout.mode} visible={isVisible && open} otherClose={closeGuard} inventoryPort={inventory} inventoryVersion={`${resultsKey}#${settledTurns}`} overview={overview} onFocusWork={setFocusWorkerId}
              createActions={creation.actions} creationError={creation.error} resolver={resolver} focusCanvasComposer={focusCanvasComposer} onMutate={recordMutation} onGuard={setGuard} renderViewer={renderViewer} />
          </TaskResourceScope>
        </div>
      )}
    </div>
  );
}
