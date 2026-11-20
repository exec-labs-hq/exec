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
import { useCanvasImport, type ImportRequest } from '../runtime/useCanvasImport.js';
import { useCanvasClipboard } from '../runtime/useCanvasClipboard.js';
import { useCanvasDrop } from '../runtime/useCanvasDrop.js';
import { useCanvasTimelineBridge } from '../runtime/useCanvasTimelineBridge.js';
import { useCanvasPanels } from '../runtime/useCanvasPanels.js';
import { useViewportMemory } from '../runtime/useViewportMemory.js';
import { CanvasChrome } from './chrome/CanvasChrome.js';
import { useCanvasDrawingStyle } from '../runtime/useCanvasDrawingStyle.js';
import { CanvasSurfacePane } from './CanvasSurfacePane.js';
import { CanvasNodeOverlays, CanvasPostChromeOverlays } from './CanvasViewOverlays.js';
import { useTimelineDockState } from '../timeline/public.js';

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
  const { importMedia, importToast, dismissImportToast } = useCanvasImport(props.tab, view,
    () => (latest.current.props.isVisible !== false && !failed.current ? latest.current.session : null),
    timelineBridge.importCallbacks);
  importRef.current = importMedia;
  const clipboard = useCanvasClipboard(props.tab, () => latest.current.view, () => latest.current.session, request => importRef.current(request));
  const clipboardRef = useRef(clipboard);
  clipboardRef.current = clipboard;
  const drawing = useCanvasDrawingStyle(pane);
  const [dragOver, setDragOver] = useState(false);
  useCanvasDrop({
    pane, getEditor: () => latest.current.view.editor, canEdit: editable, importMedia, onDragOverChange: setDragOver,
    onTimelineFileDrag: timelineBridge.onTimelineFileDrag, onTimelineFileDrop: timelineBridge.onTimelineFileDrop,
    onCanvasNodeTimelineDrag: timelineBridge.onCanvasNodeTimelineDrag, onCanvasNodeTimelineDrop: timelineBridge.onCanvasNodeTimelineDrop,
  });
  useViewportMemory({ tabId: props.tab.id, editor: view.state === 'ready' && input ? view.editor : null, ready: input !== null });
  const markViewportResize = useCanvasViewport({
    projectId: props.tab.projectId, clientId: view.clientId,
    editor: view.state === 'ready' && input ? view.editor : null,
    getViewportSize: () => session?.getViewportSize() ?? { width: 0, height: 0 },
    obstacles, isCurrent: () => session?.isCurrent() ?? false, onError: () => {},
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
    const owner = pane.current?.ownerDocument.defaultView;
    owner?.addEventListener('keydown', onKeyDown);
    return () => owner?.removeEventListener('keydown', onKeyDown);
  }, [session]);

  const chrome = {
    tab: props.tab, view, bottomInset: effectiveBottomInset, hidden: chromeHidden, contextMenu,
    onDismissContextMenu: () => setContextMenu(null), panels, onTogglePanel: togglePanel,
    onSettle: async () => { await latest.current.session?.settle(); },
    isCurrent: () => session === latest.current.session && (session?.isCurrent() ?? false),
    onOpenCanvas: props.onOpenCanvas, onCompose: props.onCompose, onOpenWindow: props.onOpenWindow,
    timelineOpen: timelineDock.open, onToggleTimeline: timelineDock.toggleOpen,
    onAddSelectionToTimeline: timelineBridge.addSelectionToTimeline,
    onClose: () => props.onClose(props.tab.id), onObstaclesChange: setObstacles,
  };
  return <section ref={pane}
    className="relative h-full min-h-0 min-w-0 overflow-hidden bg-canvas-floor"
    style={qaWidth === null ? undefined : { width: qaWidth }}
    aria-label={props.tab.title} onPointerDownCapture={() => props.onActivate(props.tab.id)}>
    {props.isVisible !== false && session && view.editor && canvasKit && <CanvasSurfacePane key={attempt} options={{
      ...(performanceQa.probe?.surface(view.editor) ?? {}),
      editor: view.editor,
      canvasKit,
      colorSpace: view.editor.graph.documentColorSpace,
      theme,
      getCanEdit: editable,
      sketchStyle: () => drawing.getStyle(latest.current.view.editor?.state.activeTool),
      getToolLocked: () => drawing.locked,
      isFocused: props.isFocused,
      showRulers,
      generation,
      obstacles,
      onActivate: () => props.onActivate(props.tab.id),
      onContextMenu: setContextMenu,
      onImport: request => request.source === 'clipboard' ? importRef.current({ source: 'clipboard', at: request.at }) : undefined,
      onInputChange: () => {},
      onInput: next => { if (currentAttempt.current === attempt) setInput(next); },
      registerInput: session.registerInput,
      onViewportResize: markViewportResize,
      onError: fail,
    }} />}
    <CanvasNodeOverlays visible={props.isVisible !== false} hasSession={Boolean(session)} editor={view.editor}
      projectId={props.tab.projectId} pane={pane} generation={generation} generationRetry={generationRetry} canEdit={editable} />
    {view.state === 'ready' && <CanvasChrome {...chrome} getDrawingStyle={drawing.getStyle} toolLocked={drawing.locked}
      onDrawingStyleChange={patch => {
        if (editable()) drawing.update(latest.current.view.editor?.state.activeTool, patch);
      }} onToggleToolLock={drawing.toggleLocked} input={input} showRulers={showRulers} presetsOpen={presetsOpen}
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
      onFocusPrompt={props.onFocusPrompt} />}
    <CanvasPostChromeOverlays projectId={props.tab.projectId} view={view} refusal={refusal}
      opening={view.state === 'ready' && !input} failure={failure} retry={retry} onClose={() => props.onClose(props.tab.id)}
      bottomInset={props.bottomInset} containerHeight={pane.current?.clientHeight} surfaceVisible={props.isVisible !== false}
      dockMounted={dockMounted} timelineDock={timelineDock} timelineBridge={timelineBridge}
      onFocusPrompt={props.onFocusPrompt} onCompose={props.onCompose}
      dragOver={dragOver && editable()} performanceQa={performanceQa} qaWidth={qaWidth} onQaWidth={setQaWidth} />
  </section>;
}
