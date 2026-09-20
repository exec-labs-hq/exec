import { useCallback } from 'react';

import { surfaceBottomInset, useComposerClearance } from '../../../conversations/public.js';
import {
  BLOCK_LANE_WIDTH,
  PlanCanvas,
  PROSE_WIDTH,
  type CanvasApi,
  type CanvasStructure,
} from '../../../workspace/documents/canvas/public.js';
import type { DocumentMode } from '../../../workspace/documents/toolbar/public.js';
import { MarkdownPreview, type PreviewApi } from '../../../workspace/documents/markdown/public.js';
import { usePlanReadingPosition } from '../hooks/usePlanReadingPosition.js';

const TOP_INSET = 16;
const TRAILING_MIN = 120;

/** Rendered and editable Plan document, retaining one mounted Canvas instance. */
export function PlanDocument({
  planId,
  value,
  mode,
  onChange,
  onSelectionChange,
  isReadOnly,
  editorRef,
  previewRef,
  composer,
  onStructureChange,
  onActiveHeadingChange,
}: {
  planId: string;
  value: string;
  mode: DocumentMode;
  onChange?: (next: string) => void;
  onSelectionChange: (selection: { section: string; text: string } | null) => void;
  isReadOnly: boolean;
  editorRef: { current: CanvasApi | null };
  previewRef: { current: PreviewApi | null };
  composer: React.ReactNode;
  onStructureChange?: (structure: CanvasStructure) => void;
  onActiveHeadingChange?: (address: string | null) => void;
}): React.JSX.Element {
  const { composerDockRef, composerClearance } = useComposerClearance();
  const scrollRef = usePlanReadingPosition(planId, value.length > 0);
  const previewing = mode === 'preview';
  const hasContent = value.trim().length > 0;
  const continueWriting = useCallback(() => {
    if (isReadOnly) return;
    editorRef.current?.focusEnd();
  }, [editorRef, isReadOnly]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto px-8"
          style={{ paddingBottom: surfaceBottomInset(composerClearance.height + composerClearance.gap) }}
        >
          {previewing && (
            <div className="mx-auto w-full" style={{ maxWidth: PROSE_WIDTH, paddingTop: TOP_INSET }}>
              {hasContent ? (
                <MarkdownPreview
                  content={value}
                  apiRef={previewRef}
                  onStructureChange={onStructureChange}
                  onActiveHeadingChange={onActiveHeadingChange}
                />
              ) : (
                <p className="type-caption text-muted-foreground">
                  This plan is empty. Choose Edit to write it, or ask an agent below.
                </p>
              )}
            </div>
          )}
          <div
            aria-hidden={previewing || undefined}
            className={previewing
              ? 'pointer-events-none invisible absolute inset-0 overflow-hidden'
              : 'mx-auto flex min-h-full w-full flex-col'}
            style={previewing ? undefined : { maxWidth: BLOCK_LANE_WIDTH, paddingTop: TOP_INSET }}
          >
            <PlanCanvas
              className="relative"
              value={value}
              onChange={onChange}
              onSelectionChange={onSelectionChange}
              display="source"
              readOnly={isReadOnly}
              placeholder="Write the plan..."
              apiRef={editorRef}
              onStructureChange={previewing ? undefined : onStructureChange}
              onActiveHeadingChange={previewing ? undefined : onActiveHeadingChange}
            />
            <div
              aria-hidden="true"
              onMouseDown={continueWriting}
              style={{ minHeight: TRAILING_MIN }}
              className={'flex-1 ' + (isReadOnly ? '' : 'cursor-text')}
            />
          </div>
        </div>
        <div
          ref={composerDockRef}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 sm:px-6"
        >
          <div className="pointer-events-auto mx-auto w-full max-w-[900px]">{composer}</div>
        </div>
      </div>
    </div>
  );
}
