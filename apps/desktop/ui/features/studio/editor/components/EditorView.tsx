import { useCallback, useRef, useState } from 'react';
import { CanvasImportToast } from '../../components/chrome/CanvasImportToast.js';
import { CanvasViewStatus } from '../../components/CanvasViewStatus.js';
import type { EditorViewProps } from '../../model/contracts.js';
import { useExportActivity } from '../../runtime/useExportActivity.js';
import { useCanvasImport, type ImportRequest } from '../../runtime/useCanvasImport.js';
import { useStudioSession } from '../../runtime/useStudioSession.js';
import { LazyTimelineDock } from '../../timeline/video-dock-public.js';
import { useEditorFileDrop } from '../runtime/useEditorFileDrop.js';
import { useEditorShortcuts } from '../runtime/useEditorShortcuts.js';
import { useEditorTimelineBridge } from '../runtime/useEditorTimelineBridge.js';
import { EditorHistoryButtons } from './EditorHistoryButtons.js';
import { EditorMotionImport } from './EditorMotionImport.js';
import { EditorOpenDraft } from './EditorOpenDraft.js';
import { EditorTitleBar } from './EditorTitleBar.js';

/**
 * The video editor of one Studio project: a title row over the preview, media and inspector panels and the
 * timeline. It shares the project's session with the canvas lifecycle (draft, save, close), but draws no canvas.
 */
export function EditorView(props: EditorViewProps) {
  const { tab } = props;
  const visible = props.isVisible !== false;
  // The session is admitted from an effect; render never allocates, never throws, and an inert view stands in until then.
  const { view, session, refusal } = useStudioSession(tab);
  const latest = useRef({ props, view, session });
  latest.current = { props, view, session };
  const pane = useRef<HTMLElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const editable = useCallback(
    () => latest.current.props.isVisible !== false && (latest.current.session?.getCanEdit() ?? false), [],
  );
  // Keeps the export status of this video current while the editor is open, however the timeline is laid out.
  useExportActivity(tab.projectId);

  const importRef = useRef<(request?: ImportRequest) => Promise<void>>(async () => {});
  const bridge = useEditorTimelineBridge({ tab, view, pane, editable, startImport: (request) => importRef.current(request) });
  const { importMedia, importToast, dismissImportToast } = useCanvasImport(
    tab, view, () => (latest.current.props.isVisible !== false ? latest.current.session : null), bridge.importCallbacks,
  );
  importRef.current = importMedia;
  useEditorFileDrop({
    pane, canEdit: () => !pane.current?.querySelector('[data-testid="scene-editor"]') && editable(), onDrop: bridge.onTimelineFileDrop,
    onDrag: (hover) => {
      setDragOver(hover !== null && !hover.overTracks);
      bridge.onTimelineFileDrag(hover?.overTracks ? hover : null);
    },
  });
  useEditorShortcuts({ pane, props, view, editable, enabled: session !== null });

  const ready = view.state === 'ready' && view.project !== null;
  const retainedRef = useRef<{ projectId: string; clientId: string; project: NonNullable<typeof view.project>; editor: typeof view.editor } | null>(null);
  if (ready && view.project) {
    retainedRef.current = { projectId: tab.projectId, clientId: view.clientId, project: view.project, editor: view.editor };
  } else if (refusal !== null || view.state === 'failed' || retainedRef.current?.projectId !== tab.projectId) {
    retainedRef.current = null;
  }
  const dockView = ready && view.project
    ? { clientId: view.clientId, project: view.project, editor: view.editor, canEdit: view.canEdit }
    : view.state === 'loading' && retainedRef.current?.projectId === tab.projectId
      ? { ...retainedRef.current, canEdit: false }
      : null;
  const { onFocusPrompt } = props;
  return (
    <section ref={pane} data-testid="editor-view" aria-label={tab.title}
      className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-canvas-floor"
      style={{ paddingBottom: props.bottomInset }} onPointerDownCapture={() => props.onActivate(tab.id)}>
      {dockView && (
        <EditorTitleBar tab={tab} canEdit={editable} editable={visible && dockView.canEdit} editor={dockView.editor}>
          {visible && !tab.readOnly && props.onOpenCanvas && <EditorOpenDraft tab={tab} openCanvas={props.onOpenCanvas} />}
          {visible && !tab.readOnly && dockView.canEdit && props.onOpenCanvas && (
            <EditorMotionImport key={`${tab.threadId}:${tab.projectId}`} tab={tab} openCanvas={props.onOpenCanvas} onCompose={props.onCompose} />
          )}
          <EditorHistoryButtons history={view.history} canEdit={dockView.canEdit} onUndo={() => dockView.editor?.undo.undo()} onRedo={() => dockView.editor?.undo.redo()} />
        </EditorTitleBar>
      )}
      <div className="relative min-h-0 flex-1">
        {dockView && (
          <LazyTimelineDock
            projectId={tab.projectId} clientId={dockView.clientId} project={dockView.project} editor={dockView.editor}
            mode="expanded" modeLocked surfaceVisible={visible}
            editorMediaAccess={dockView.canEdit ? 'write' : 'read'}
            popoutContext={bridge.popoutContext} preview={props.preview} externalHover={bridge.externalHover}
            onImportMedia={bridge.importForTimeline}
            onFocusPrompt={onFocusPrompt ? () => onFocusPrompt({ kind: 'timeline_audio' }) : undefined}
            onCompose={!tab.readOnly && dockView.canEdit ? props.onCompose : undefined}
          />
        )}
      </div>
      {dragOver && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-2 z-30 flex items-start justify-center rounded-card border border-dashed border-primary/40 bg-primary/[0.04] pt-14 transition-opacity duration-(--duration-fast)">
          <span className="rounded-card border border-border bg-floating-panel px-3 py-1.5 type-caption text-foreground shadow-floating">
            Drop on the timeline to add media
          </span>
        </div>
      )}
      <CanvasImportToast toast={importToast} onDismiss={dismissImportToast} />
      <CanvasViewStatus view={view} refusal={refusal} opening={false}
        failure={false} retry={() => void view.retry().catch(() => undefined)} onClose={() => props.onClose(tab.id)} noun="video" />
    </section>
  );
}
