import { useContext, useEffect, useRef, useState } from 'react';
import type { CanvasContextMenuEvent, CanvasInputController } from '@exec-studio/input';
import { canvasFramePreset } from '@exec-studio/core/exec-frame-presets';
import type { Rect } from '@exec-studio/scene-graph/primitives';
import type { CanvasViewProps } from '../model/contracts.js';
import type { CanvasPreset } from '../model/chrome.js';
import { useStudioSession } from '../runtime/useStudioSession.js';
import { useCanvasKitPreparation } from '../runtime/useCanvasKitPreparation.js';
import { dispatchCanvasShortcut } from '../runtime/canvas-shortcuts.js';
import { useCanvasPerformanceProbe, useCanvasOpeningPhases } from '../runtime/useCanvasPerformanceProbe.js';
import { StudioWorkspaceContext } from '../runtime/workspace-context.js';
import { useCanvasViewport } from '../runtime/useCanvasViewport.js';
import { usePresentationThemeOwner } from '../runtime/usePresentationThemeOwner.js';
import { useGenerationOverlay } from '../runtime/useGenerationOverlay.js';
import { useGenerationRetry } from '../runtime/useGenerationRetry.js';
import { useNodeAudioVisibility } from '../runtime/useNodeAudio.js';
import { AudioNodeOverlay } from './overlay/AudioNodeOverlay.js';
import { GenerationRetryLayer } from './overlay/GenerationRetryLayer.js';
import { useCanvasImport, type ImportRequest } from '../runtime/useCanvasImport.js';
import { useCanvasClipboard } from '../runtime/useCanvasClipboard.js';
import { useCanvasDrop } from '../runtime/useCanvasDrop.js';
import { useCanvasTimelineBridge } from '../runtime/useCanvasTimelineBridge.js';
import { useCanvasPanels } from '../runtime/useCanvasPanels.js';
import { useViewportMemory } from '../runtime/useViewportMemory.js';
import { CanvasChrome } from './chrome/CanvasChrome.js';
import { CanvasSurfacePane } from './CanvasSurfacePane.js';
import { CanvasViewStatus } from './CanvasViewStatus.js';
import { CanvasPerformanceQa } from './CanvasPerformanceQa.js';
import { useTimelineDockState } from '../timeline/public.js';
import { LazyTimelineDock } from '../timeline/video-dock-public.js';

/** The Canvas surface composition. The chrome is mounted here and shares the same session, input owner and theme owner. */
export function CanvasView(props: CanvasViewProps) {
  const performanceQa = useCanvasPerformanceProbe(`${props.tab.id}:${props.tab.projectId}`);
  const [qaWidth, setQaWidth] = useState<680 | 440 | null>(null);
  useEffect(() => {
    if (performanceQa.snapshot?.state === 'retired') setQaWidth(null);
  }, [performanceQa.snapshot?.state]);
  // The session is admitted from an effect; render never allocates, never throws, and an inert view stands in until then.
  const { view, session, refusal } = useStudioSession(props.tab);
  const latest = useRef({ props, view, session });
  latest.current = { props, view, session };
  const [input, setInput] = useState<CanvasInputController | null>(null);
  const [failure, setFailure] = useState(false);
  const failed = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const canvasKit = useCanvasKitPreparation(attempt);
  useCanvasOpeningPhases(performanceQa.probe, canvasKit, session && view.state === 'ready' ? view.editor : null,
    session?.getOpeningStages);
  const currentAttempt = useRef(attempt);
  currentAttempt.current = attempt;
  // Local chrome state; never persisted, never in editor state.
  const [chromeHidden, setChromeHidden] = useState(false);
  const [showRulers, setShowRulers] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuEvent | null>(null);
  const [obstacles, setObstacles] = useState<readonly Rect[]>([]);
  const { panels, toggle: togglePanel } = useCanvasPanels(); // window-wide preference, hidden by default
  const togglePanelRef = useRef(togglePanel);
  togglePanelRef.current = togglePanel;
  // Read straight from the context: a surface rendered without an owner simply has no Save shortcut.
  const workspace = useContext(StudioWorkspaceContext);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const editable = () => latest.current.props.isVisible !== false
    && !failed.current && (latest.current.session?.getCanEdit() ?? false);
  const pane = useRef<HTMLElement>(null);
  const timelineDock = useTimelineDockState(props.tab.projectId, view.project);
  const importRef = useRef<(request?: ImportRequest) => Promise<void>>(async () => {});
  const timelineBridge = useCanvasTimelineBridge({
    tab: props.tab, view, pane, editable, timelineDock, startImport: (request) => importRef.current(request),
  });
  const { importMedia, importToast, dismissImportToast } = useCanvasImport(
    props.tab,
    view,
    () => (latest.current.props.isVisible !== false && !failed.current ? latest.current.session : null),
    timelineBridge.importCallbacks,
  );
  importRef.current = importMedia;
  const clipboard = useCanvasClipboard(props.tab, () => latest.current.view, () => latest.current.session, request => importRef.current(request));
  const clipboardRef = useRef(clipboard);
  clipboardRef.current = clipboard;
  const [dragOver, setDragOver] = useState(false);
  useCanvasDrop({
    pane,
    getEditor: () => latest.current.view.editor,
    canEdit: editable,
    importMedia,
    onDragOverChange: setDragOver,
    onTimelineFileDrag: timelineBridge.onTimelineFileDrag,
    onTimelineFileDrop: timelineBridge.onTimelineFileDrop,
    onCanvasNodeTimelineDrag: timelineBridge.onCanvasNodeTimelineDrag,
    onCanvasNodeTimelineDrop: timelineBridge.onCanvasNodeTimelineDrop,
  });
  // First open fits the content; a remount shows each page where the person left it (UI memory, this session).
  useViewportMemory({ tabId: props.tab.id, editor: view.state === 'ready' && input ? view.editor : null, ready: input !== null });
  // Reports start once a surface is attached and measured, and restart after
  // every recovery. They are advisory: a failed report is sent again on the
  // next real change and never fails the pane.
  const markViewportResize = useCanvasViewport({
    projectId: props.tab.projectId,
    clientId: view.clientId,
    editor: view.state === 'ready' && input ? view.editor : null,
    getViewportSize: () => session?.getViewportSize() ?? { width: 0, height: 0 },
    obstacles,
    isCurrent: () => session?.isCurrent() ?? false,
    onError: () => {},
  });
  const fail = () => { failed.current = true; setFailure(true); };
  // The one presentation-theme observer lives here (always mounted), not in the conditional surface pane.
  const theme = usePresentationThemeOwner(fail, attempt);
  const generation = useGenerationOverlay(view.project);
  const generationRetry = useGenerationRetry({
    projectId: props.tab.projectId, clientId: view.clientId, isCurrent: () => latest.current.session?.isCurrent() ?? false,
  });
  useNodeAudioVisibility(props.tab.projectId, props.isVisible !== false);
  const dockMounted = view.state === 'ready' && view.project !== null && timelineDock.open;
  const effectiveBottomInset = props.bottomInset + (dockMounted && timelineDock.mode === 'dock' ? timelineDock.dockHeight : 0);
  const retry = () => {
    failed.current = false;
    setFailure(false);
    setInput(null);
    setAttempt(value => value + 1);
    void view.retry().catch(fail);
  };
  // Preset creation at current authority (re-read at call time, copied editor action creates, centers and selects).
  const createPreset = (preset: CanvasPreset) => {
    const editor = latest.current.view.editor;
    if (!editor || !editable()) return;
    try { editor.createFrameFromPreset(canvasFramePreset(preset)); } catch { fail(); }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (latest.current.props.isVisible === false) return;
      dispatchCanvasShortcut(event, {
        latest, togglePanelRef, workspaceRef, clipboardRef, importRef,
        onAddSelectionToTimeline: timelineBridge.addSelectionToTimeline,
        onToggleTimelineExpanded: timelineBridge.toggleTimelineExpanded,
        editable, setPresetsOpen, setShowRulers, setChromeHidden, fail,
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session]);

  return <section ref={pane} className="relative h-full min-h-0 min-w-0 overflow-hidden bg-canvas-floor"
    style={qaWidth === null ? undefined : { width: qaWidth }}
    aria-label={props.tab.title} onPointerDownCapture={() => props.onActivate(props.tab.id)}>
    {props.isVisible !== false && session && view.editor && canvasKit && <CanvasSurfacePane key={attempt} options={{
      ...(performanceQa.probe?.surface(view.editor) ?? {}),
      editor: view.editor,
      canvasKit,
      colorSpace: view.editor.graph.documentColorSpace,
      theme,
      getCanEdit: editable,
      isFocused: props.isFocused,
      showRulers,
      generation,
      obstacles,
      onActivate: () => props.onActivate(props.tab.id),
      onContextMenu: setContextMenu,
      // Finder drops arrive through the native drop capability (useCanvasDrop); only pasted images start here.
      onImport: request => request.source === 'clipboard' ? importRef.current({ source: 'clipboard', at: request.at }) : undefined,
      onInputChange: () => {},
      onInput: next => { if (currentAttempt.current === attempt) setInput(next); },
      registerInput: session.registerInput,
      onViewportResize: markViewportResize,
      onError: fail,
    }} />}
    {session && view.editor && generation && <GenerationRetryLayer editor={view.editor} owner={generation} pane={pane}
      retry={generationRetry} canEdit={editable} />}
    {props.isVisible !== false && session && view.editor && (
      <AudioNodeOverlay editor={view.editor} projectId={props.tab.projectId} />
    )}
    {view.state === 'ready' && <CanvasChrome // Only a ready pane has editable chrome; loading/failed stay CanvasViewStatus
      tab={props.tab} view={view} input={input} bottomInset={effectiveBottomInset}
      hidden={chromeHidden} showRulers={showRulers}
      presetsOpen={presetsOpen} contextMenu={contextMenu}
      onDismissContextMenu={() => setContextMenu(null)}
      panels={panels} onTogglePanel={togglePanel}
      onToggleChrome={() => setChromeHidden(value => !value)}
      onToggleRulers={() => setShowRulers(value => !value)}
      onOpenPresets={() => setPresetsOpen(true)} onDismissPresets={() => setPresetsOpen(false)}
      onCreatePreset={createPreset}
      onImport={() => importMedia()}
      onImportAt={at => importMedia({ source: 'dialog', at })}
      onAddImageFill={nodeId => importMedia({ source: 'dialog', fillNodeId: nodeId })}
      importError={clipboard.clipboardNotice}
      importToast={importToast}
      onDismissImportToast={dismissImportToast}
      onCopySelection={clipboard.copySelection} onPasteAt={clipboard.pasteAt}
      onSettle={async () => { await latest.current.session?.settle(); }}
      onFocusPrompt={props.onFocusPrompt}
      onOpenCanvas={props.onOpenCanvas}
      onCompose={props.onCompose}
      onOpenWindow={props.onOpenWindow}
      timelineOpen={timelineDock.open}
      onToggleTimeline={timelineDock.toggleOpen}
      onAddSelectionToTimeline={timelineBridge.addSelectionToTimeline}
      onClose={() => props.onClose(props.tab.id)}
      onObstaclesChange={setObstacles} />}
    {dockMounted && view.project && (
      <div
        className={timelineDock.mode === 'expanded' ? 'absolute inset-0 z-20' : 'absolute inset-x-0 z-10'}
        style={timelineDock.mode === 'expanded' ? undefined : { bottom: props.bottomInset }}
      >
        <LazyTimelineDock
          projectId={props.tab.projectId}
          clientId={view.clientId}
          project={view.project}
          editor={view.editor}
          height={timelineDock.dockHeight}
          mode={timelineDock.mode}
          containerHeight={pane.current?.clientHeight}
          surfaceVisible={props.isVisible !== false}
          popoutContext={timelineBridge.popoutContext}
          externalHover={timelineBridge.externalHover}
          onModeChange={timelineDock.setMode}
          onRevealNode={timelineBridge.revealNode}
          onHeightChange={timelineDock.setDockHeight}
          onClose={() => timelineDock.setOpen(false)}
        />
      </div>
    )}
    {dragOver && editable() && (
      <div aria-hidden className="pointer-events-none absolute inset-2 z-20 flex items-start justify-center rounded-card border border-dashed border-primary/40 bg-primary/[0.04] pt-14 transition-opacity duration-(--duration-fast)">
        <span className="rounded-card border border-border bg-floating-panel px-3 py-1.5 type-caption text-foreground shadow-floating">
          Drop images to import - up to 100 MB
        </span>
      </div>
    )}
    <CanvasViewStatus view={view} title={props.tab.title} refusal={refusal}
      opening={view.state === 'ready' && !input} failure={failure} retry={retry}
      onClose={() => props.onClose(props.tab.id)} />
    {performanceQa.probe && performanceQa.snapshot && <CanvasPerformanceQa
      probe={performanceQa.probe} snapshot={performanceQa.snapshot}
      qaWidth={qaWidth} onQaWidth={setQaWidth} />}
  </section>;
}
