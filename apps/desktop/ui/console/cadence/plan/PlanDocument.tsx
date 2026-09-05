/**
 * The plan document and its docked composer.
 *
 * A plan is read far more often than it is written, so it opens rendered. The
 * Markdown itself is one toggle away, in the same control the workspace
 * Markdown tab uses. That strip carries no file name here: a plan is named by
 * its own first line and saves itself, so there is nothing to put at that end
 * and nothing is invented to fill it.
 *
 * The editor stays mounted in both modes, hidden behind the rendered page.
 * Several things on this surface act through it - a comment revealing its
 * anchor, a targeted fix resolving a block by hash, an agent inserting a
 * section as one undoable transaction - and every one of them would have to
 * grow a second, weaker path if the editor came and went with a toggle. It is
 * kept out of the flow and out of the accessibility tree, so what is hidden is
 * a working document rather than a stale one.
 *
 * Three things about the writing view are deliberate:
 *
 * 1. The document column fills the pane. Previously it was sized to its
 *    content, so a short plan left the rest of the pane as visibly dead space
 *    below the last line. `min-h-full` on the column plus a growing trailing
 *    region means the page always looks like a page.
 * 2. That trailing region is clickable. Clicking below the last line of a
 *    document should put the caret at the end of it, the way every editor
 *    behaves; an inert strip that swallows the click does not.
 * 3. The column is as wide as the block lane, not as wide as the prose measure.
 *    The canvas centres its own 680px text column inside this, which is what
 *    lets a diagram break out symmetrically without prose getting wider.
 *
 * The floating composer and its measured bottom padding follow the same
 * contract as the transcript and the code editor, so all three keep the final
 * line reachable and follow the composer at the same rate while it animates.
 */
import { useCallback } from 'react';
import { PlanCanvas, BLOCK_LANE_WIDTH, PROSE_WIDTH } from '../../editor/canvas/index.js';
import type { CanvasApi, CanvasStructure } from '../../editor/canvas/index.js';
import { DocumentToolbar, type DocumentMode } from '../../editor/DocumentToolbar.js';
import { MarkdownPreview, type PreviewApi } from '../../editor/MarkdownPreview.js';
import { surfaceBottomInset } from '../../editor/composer-clearance.js';
import { useComposerClearance } from '../../useComposerClearance.js';
import { usePlanReadingPosition } from './usePlanReadingPosition.js';

/**
 * Space above the title. Enough to breathe, not enough to look empty.
 *
 * Halved when the mode strip arrived: 32px of air made sense below a single
 * header band, and read as a gap once there were two.
 */
const TOP_INSET = 16;

/** The shortest the click-to-continue region is allowed to be. */
const TRAILING_MIN = 120;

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
  /** Identity for the remembered reading position. */
  planId: string;
  value: string;
  /**
   * Reading the rendered plan, or working on its Markdown. Always `preview` to
   * begin with.
   *
   * This was briefly conditional on the plan having content, which is wrong in
   * the ordinary case: a plan is fetched, so the pane exists before its text
   * does, and an empty draft at first paint meant every plan opened as Markdown
   * and stayed there. An empty plan says so in the rendered view instead.
   */
  mode: DocumentMode;
  onChange?: (next: string) => void;
  onSelectionChange: (selection: { section: string; text: string } | null) => void;
  isReadOnly: boolean;
  editorRef: { current: CanvasApi | null };
  /** Navigation for the rendered half, so Contents works in either mode. */
  previewRef: { current: PreviewApi | null };
  composer: React.ReactNode;
  onStructureChange?: (structure: CanvasStructure) => void;
  onActiveHeadingChange?: (address: string | null) => void;
}): React.JSX.Element {
  const { composerDockRef, composerClearance } = useComposerClearance();
  // Gated on content: restoring a position into an empty pane would scroll
  // nowhere and then be overwritten when the real document arrives.
  const scrollRef = usePlanReadingPosition(planId, value.length > 0);
  const previewing = mode === 'preview';
  const hasContent = value.trim().length > 0;

  const continueWriting = useCallback(() => {
    if (isReadOnly) return;
    editorRef.current?.focusEnd();
  }, [editorRef, isReadOnly]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Formatting only, and only while writing. The toggle itself lives in
          the plan header, so nothing here is held open for it. */}
      <DocumentToolbar
        canvas={editorRef}
        file={null}
        readOnly={isReadOnly}
        mode={mode}
        onModeChange={null}
      />
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto px-8"
          style={{
            paddingBottom: surfaceBottomInset(composerClearance.height + composerClearance.gap),
          }}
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
                  This plan is empty. Switch to Developer to write it, or ask an agent below.
                </p>
              )}
            </div>
          )}
          <div
            aria-hidden={previewing || undefined}
            // Out of the flow while reading, so it neither adds scroll height
            // nor takes a click, and still has a real box to measure itself in.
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
              // Reported by whichever half is on screen. Two scroll spies
              // answering the same question would fight over the rail.
              onStructureChange={previewing ? undefined : onStructureChange}
              onActiveHeadingChange={previewing ? undefined : onActiveHeadingChange}
            />
            {/* Not a button: it carries no label, appears in no tab order, and
                exists only so a click below the text lands in the text. */}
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
