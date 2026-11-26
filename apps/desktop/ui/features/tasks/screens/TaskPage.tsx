import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isEditorSurface } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { useOptionalOrchestration } from '../../orchestration/public.js';
import { useSavedCanvasRefresh } from '../../studio/public.js';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LiveTaskChat, type LiveTaskChatProps } from '../components/LiveTaskChat.js';
import { ResourcePanelDivider } from '../components/ResourcePanelDivider.js';
import { PersonalBotHeader, type PersonalBotBinding } from '../components/PersonalBotHeader.js';
import { TaskResourceScope, TaskStudioScope } from '../components/TaskResourceScope.js';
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
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import type { EditorChatDock } from '../../workspace/public.js';

export interface TaskPanelPresentation {
  readonly hideComposer: boolean;
  readonly composerRightInset: number;
  /** `inHeader` means the bot header carries the toggle, so the window title bar need not. */
  readonly sidebar: { readonly open: boolean; readonly toggle: () => void; readonly inHeader: boolean } | null;
  readonly editor?: Pick<EditorChatDock, 'projectId' | 'title' | 'bot'>;
  readonly canvas?: { accountId: string | null; conversationId: string; projectId: string; title: string; draft: boolean; surface?: 'editor' };
}
export const CLOSED_PANEL_PRESENTATION: TaskPanelPresentation = { hideComposer: false, composerRightInset: 0, sidebar: null };

export interface TaskPageProps extends Omit<LiveTaskChatProps, 'rightInset' | 'onOpenResource' | 'onResultsObserved' | 'onOverviewObserved' | 'focusWorkerId' | 'onWorkerFocused'> {
  accountId: string | null;
  isVisible?: boolean;
  storage?: PanelStoragePort | null;
  resolver?: PanelResourceResolverPort;
  closeGuard?: PanelCloseGuard;
  inventory?: PanelInventoryPort;
  canvasScope?: { threadId: string; writable: boolean };
  onViewerOpened?: () => void;
  onReturnToBot?: () => void;
  renderViewer: (entry: PanelEntry, context: TaskViewerContext) => React.ReactNode;
  onPresentationChange?: (presentation: TaskPanelPresentation) => void;
  renderComposer?: (panel: TaskPanelPresentation, transcript?: ReactNode) => ReactNode;
  botSummary?: Pick<TaskSummary, 'title' | 'appearance'>;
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
  return (
    <TaskStudioScope
      accountId={props.accountId}
      conversationId={props.purpose === 'personal' ? props.conversationId : null}
    >
      {props.purpose !== 'personal' ? (
        <>
          <LiveTaskChat {...props} />
          {props.renderComposer?.(CLOSED_PANEL_PRESENTATION)}
        </>
      ) : (
        <TaskPageHost key={`${props.accountId ?? 'none'}:${props.conversationId}`} {...props} />
      )}
    </TaskStudioScope>
  );
}

function TaskPageHost({
  accountId, isVisible = true, storage, resolver, closeGuard, inventory, canvasScope, onViewerOpened, onReturnToBot, renderViewer, onPresentationChange, renderComposer, botIdentity, botSummary, identityRevision, onIdentitySaved, onTalk, ...chat
}: TaskPageProps): React.JSX.Element {
  const resolvedIdentity = usePersonalBotIdentity(accountId, chat.conversationId, identityRevision, onIdentitySaved);
  const identityBinding = botIdentity ?? resolvedIdentity.binding;
  const regionRef = useRef<HTMLDivElement>(null);
  const contentWidth = useMeasuredWidth(regionRef);
  const defaultStorage = useRef<PanelStoragePort | null | undefined>(undefined);
  if (storage === undefined && defaultStorage.current === undefined) defaultStorage.current = browserStorage();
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
  const activeEntry = state.entries.find((entry) => entry.key === state.activeKey);
  const viewing = Boolean(activeEntry);
  const open = state.open;
  const selected = activeEntry?.tab;
  const editor = open && activeEntry?.status === 'ready' && selected?.kind === 'canvas'
    && isEditorSurface(selected) && !selected.detached && !selected.detachedWindow ? selected : null;
  const overviewLayout = computePanelLayout(contentWidth, state.preferredWidth, true);
  const overviewDocked = overviewLayout.mode === 'docked';
  const layout = editor ? { mode: 'replace' as const } : viewing ? computePanelLayout(contentWidth, state.preferredWidth) : overviewLayout;
  const replace = open && layout.mode === 'replace';
  const floating = open && !viewing && layout.mode === 'docked';
  const hasHeader = Boolean(identityBinding || creation.actions);
  // The header row drops the toggle when a viewer opens (docked or replace) or in the editor, so the full-width title bar carries it.
  const headerToggle = hasHeader && !editor && !replace && !(open && viewing);
  const composerRightInset = open && layout.mode === 'docked' ? layout.panelWidth + 1 : 0;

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
  const { onStateChange } = chat;
  const observeState = useCallback((state: string) => {
    if (state === 'ready' || state === 'idle') setSettledTurns((count) => count + 1);
    onStateChange(state);
  }, [onStateChange]);
  const [focusWorkerId, setFocusWorkerId] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusWorkerId(null), []);

  const { show, hide, restored } = rawController;
  const decidedOpen = useRef(false);
  useEffect(() => {
    if (decidedOpen.current || contentWidth === null) return;
    decidedOpen.current = true;
    if (!restored && overviewDocked) show();
  }, [contentWidth, overviewDocked, restored, show]);
  const toggle = useCallback(() => { if (open) hide(); else show(); }, [open, show, hide]);

  const viewerShown = open && viewing;
  useEffect(() => {
    if (!viewerShown || !isVisible) { revealed.current = false; return; }
    if (!revealed.current) { revealed.current = true; onViewerOpened?.(); }
  }, [viewerShown, isVisible, onViewerOpened]);

  const [hiddenCanvas, setHiddenCanvas] = useState<string | null>(null);
  const focusCanvasComposer = (projectId: string) => {
    if (!replace || editor) return;
    setHiddenCanvas(projectId);
    hide();
  };
  const composeCanvas = isVisible && selected?.kind === 'canvas'
    && canvasScope?.writable === true && selected.threadId === canvasScope.threadId
    && !selected.readOnly && (open || selected.projectId === hiddenCanvas) ? selected : null;
  useEffect(() => { if (open || !isVisible) setHiddenCanvas(null); }, [open, isVisible]);
  const panel = useMemo<TaskPanelPresentation>(() => ({
    hideComposer: replace, composerRightInset, sidebar: isVisible ? { open, toggle, inHeader: headerToggle } : null,
    canvas: composeCanvas ? { accountId, conversationId: chat.conversationId, projectId: composeCanvas.projectId,
      title: composeCanvas.title, draft: composeCanvas.draft === true, surface: composeCanvas.surface } : undefined,
  }), [replace, composerRightInset, isVisible, open, toggle, headerToggle, composeCanvas, accountId, chat.conversationId]);
  useLayoutEffect(() => { onPresentationChange?.(panel); }, [onPresentationChange, panel]);
  useLayoutEffect(() => () => onPresentationChange?.(CLOSED_PANEL_PRESENTATION), [onPresentationChange]);

  const shown = useRef(false);
  if (open) shown.current = true;

  const transcript = <LiveTaskChat {...chat} personalIdentity={identityBinding?.identity} onStateChange={observeState}
    bottomInset={editor ? 0 : chat.bottomInset}
    rightInset={floating && layout.mode === 'docked' ? layout.panelWidth : 0}
    onOpenResource={openResource} onResultsObserved={observeResults}
    onOverviewObserved={observeOverview} focusWorkerId={focusWorkerId} onWorkerFocused={clearFocus} />;
  const bot = identityBinding?.identity ?? botSummary;
  const returnToBot = useCallback(() => {
    rawController.showOverview();
    if (!overviewDocked) rawController.hide();
    onReturnToBot?.();
  }, [rawController.showOverview, rawController.hide, overviewDocked, onReturnToBot]);
  const editorDock = editor && activeEntry ? {
    projectId: JSON.stringify([accountId, chat.conversationId, editor.projectId]),
    title: editor.title,
    bot: {
      name: bot?.title ?? 'this bot',
      appearance: bot?.appearance?.preset,
      onReturn: returnToBot,
    },
  } : undefined;

  return (
    <div ref={regionRef} className="relative flex h-full min-h-0 min-w-0">
      <div hidden={replace && (!editor || !renderComposer)} className={editor && renderComposer ? 'contents' : 'flex min-h-0 min-w-0 flex-1 flex-col'}>
        {hasHeader && !editor && <PersonalBotHeader
          binding={identityBinding ? { ...identityBinding, readOnly, onTalk } : null}
          createActions={!replace && !(open && viewing) ? creation.actions : undefined}
          sidebarToggle={headerToggle && isVisible ? { open, toggle } : undefined} />}
        {!botIdentity && resolvedIdentity.failed && (
          <ErrorNotice title="Couldn't load assistant identity. Try reopening this task." />
        )}
        {!open && creation.error && <ErrorNotice title={creation.error} />}
        {renderComposer
          ? renderComposer({ ...panel, editor: editorDock }, transcript)
          : <div className="relative min-h-0 min-w-0 flex-1">{transcript}</div>}
      </div>
      {open && viewing && layout.mode === 'docked' && <ResourcePanelDivider panelWidth={layout.panelWidth} onResize={controller.setWidth} />}
      {shown.current && (
        <div hidden={!open} className={floating ? `pointer-events-none absolute bottom-0 right-0 z-10 flex min-h-0 min-w-0 ${hasHeader ? 'top-9' : 'top-0'}` : 'flex min-h-0 min-w-0 shrink-0'} style={layout.mode === 'docked' ? { width: layout.panelWidth } : { flex: '1 1 0%' }}>
          <TaskResourceScope controller={controller} accountId={accountId} conversationId={chat.conversationId} onMutate={recordMutation}>
            <TaskResourceSurface controller={controller} conversationId={chat.conversationId} mode={layout.mode} keepOverviewOpenOnBack={Boolean(editor && overviewDocked)} visible={isVisible && open} otherClose={closeGuard} inventoryPort={inventory} inventoryVersion={`${resultsKey}#${settledTurns}`} overview={overview} onFocusWork={setFocusWorkerId}
              createActions={creation.actions} creationError={creation.error} resolver={resolver} focusCanvasComposer={focusCanvasComposer} onMutate={recordMutation} onGuard={setGuard} renderViewer={renderViewer} />
          </TaskResourceScope>
        </div>
      )}
    </div>
  );
}
