import type { ComponentProps, RefObject } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import type { CanvasChromeProps } from '../model/chrome.js';
import type { StudioProjectView } from '../model/project-view.js';
import type { useCanvasPerformanceProbe } from '../runtime/useCanvasPerformanceProbe.js';
import type { useGenerationOverlay } from '../runtime/useGenerationOverlay.js';
import type { useGenerationRetry } from '../runtime/useGenerationRetry.js';
import type { useCanvasTimelineBridge } from '../runtime/useCanvasTimelineBridge.js';
import type { TimelineDockState } from '../timeline/public.js';
import { LazyTimelineDock } from '../timeline/video-dock-public.js';
import { AudioNodeOverlay } from './overlay/AudioNodeOverlay.js';
import { GenerationRetryLayer } from './overlay/GenerationRetryLayer.js';
import { CanvasPerformanceQa } from './CanvasPerformanceQa.js';
import { CanvasViewStatus } from './CanvasViewStatus.js';

export function CanvasNodeOverlays({
  visible,
  hasSession,
  editor,
  projectId,
  pane,
  generation,
  generationRetry,
  canEdit,
}: {
  visible: boolean;
  hasSession: boolean;
  editor: Editor | null;
  projectId: string;
  pane: RefObject<HTMLElement | null>;
  generation: ReturnType<typeof useGenerationOverlay>;
  generationRetry: ReturnType<typeof useGenerationRetry>;
  canEdit: () => boolean;
}) {
  return (
    <>
      {hasSession && editor && generation && (
        <GenerationRetryLayer editor={editor} owner={generation} pane={pane} retry={generationRetry} canEdit={canEdit} />
      )}
      {visible && hasSession && editor && <AudioNodeOverlay editor={editor} projectId={projectId} />}
    </>
  );
}

export function CanvasPostChromeOverlays({
  projectId,
  view,
  refusal,
  opening,
  failure,
  retry,
  onClose,
  bottomInset,
  containerHeight,
  surfaceVisible,
  dockMounted,
  timelineDock,
  timelineBridge,
  onFocusPrompt,
  onCompose,
  dragOver,
  performanceQa,
  qaWidth,
  onQaWidth,
}: {
  projectId: string;
  view: StudioProjectView;
  refusal: ComponentProps<typeof CanvasViewStatus>['refusal'];
  opening: boolean;
  failure: boolean;
  retry: () => void;
  onClose: () => void;
  bottomInset: number;
  containerHeight: number | undefined;
  surfaceVisible: boolean;
  dockMounted: boolean;
  timelineDock: TimelineDockState;
  timelineBridge: ReturnType<typeof useCanvasTimelineBridge>;
  onFocusPrompt?: CanvasChromeProps['onFocusPrompt'];
  onCompose?: CanvasChromeProps['onCompose'];
  dragOver: boolean;
  performanceQa: ReturnType<typeof useCanvasPerformanceProbe>;
  qaWidth: 680 | 440 | null;
  onQaWidth: (width: 680 | 440 | null) => void;
}) {
  return (
    <>
      {dockMounted && view.project && (
        <div
          className={timelineDock.mode === 'expanded' ? 'absolute inset-0 z-20' : 'absolute inset-x-0 z-10'}
          style={timelineDock.mode === 'expanded' ? undefined : { bottom: bottomInset }}
        >
          <LazyTimelineDock
            projectId={projectId}
            clientId={view.clientId}
            project={view.project}
            editor={view.editor}
            height={timelineDock.dockHeight}
            mode={timelineDock.mode}
            containerHeight={containerHeight}
            surfaceVisible={surfaceVisible}
            popoutContext={timelineBridge.popoutContext}
            externalHover={timelineBridge.externalHover}
            onModeChange={timelineDock.setMode}
            onRevealNode={timelineBridge.revealNode}
            onImportMedia={timelineBridge.importForTimeline}
            onFocusPrompt={onFocusPrompt ? () => onFocusPrompt({ kind: 'timeline_audio' }) : undefined}
            onCompose={onCompose}
            onHeightChange={timelineDock.setDockHeight}
            onClose={() => timelineDock.setOpen(false)}
          />
        </div>
      )}
      {dragOver && (
        <div aria-hidden className="pointer-events-none absolute inset-2 z-20 flex items-start justify-center rounded-card border border-dashed border-primary/40 bg-primary/[0.04] pt-14 transition-opacity duration-(--duration-fast)">
          <span className="rounded-card border border-border bg-floating-panel px-3 py-1.5 type-caption text-foreground shadow-floating">
            Drop images to import - up to 100 MB
          </span>
        </div>
      )}
      <CanvasViewStatus view={view} refusal={refusal} opening={opening} failure={failure} retry={retry} onClose={onClose} />
      {performanceQa.probe && performanceQa.snapshot && (
        <CanvasPerformanceQa probe={performanceQa.probe} snapshot={performanceQa.snapshot} qaWidth={qaWidth} onQaWidth={onQaWidth} />
      )}
    </>
  );
}
