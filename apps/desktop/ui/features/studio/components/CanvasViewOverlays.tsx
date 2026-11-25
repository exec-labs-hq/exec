import type { ComponentProps, RefObject } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import type { StudioProjectView } from '../model/project-view.js';
import type { useCanvasPerformanceProbe } from '../runtime/useCanvasPerformanceProbe.js';
import type { useGenerationOverlay } from '../runtime/useGenerationOverlay.js';
import type { useGenerationRetry } from '../runtime/useGenerationRetry.js';
import { GenerationRetryLayer } from './overlay/GenerationRetryLayer.js';
import { CanvasPerformanceQa } from './CanvasPerformanceQa.js';
import { CanvasViewStatus } from './CanvasViewStatus.js';

export function CanvasNodeOverlays({
  hasSession,
  editor,
  pane,
  generation,
  generationRetry,
  canEdit,
}: {
  hasSession: boolean;
  editor: Editor | null;
  pane: RefObject<HTMLElement | null>;
  generation: ReturnType<typeof useGenerationOverlay>;
  generationRetry: ReturnType<typeof useGenerationRetry>;
  canEdit: () => boolean;
}) {
  if (!hasSession || !editor || !generation) return null;
  return <GenerationRetryLayer editor={editor} owner={generation} pane={pane} retry={generationRetry} canEdit={canEdit} />;
}

export function CanvasPostChromeOverlays({
  view,
  refusal,
  opening,
  failure,
  retry,
  onClose,
  dragOver,
  performanceQa,
  qaWidth,
  onQaWidth,
}: {
  view: StudioProjectView;
  refusal: ComponentProps<typeof CanvasViewStatus>['refusal'];
  opening: boolean;
  failure: boolean;
  retry: () => void;
  onClose: () => void;
  dragOver: boolean;
  performanceQa: ReturnType<typeof useCanvasPerformanceProbe>;
  qaWidth: 680 | 440 | null;
  onQaWidth: (width: 680 | 440 | null) => void;
}) {
  return (
    <>
      {dragOver && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-2 z-30 flex items-start justify-center rounded-card border border-dashed border-primary/40 bg-primary/[0.04] pt-14 transition-opacity duration-(--duration-fast)">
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
