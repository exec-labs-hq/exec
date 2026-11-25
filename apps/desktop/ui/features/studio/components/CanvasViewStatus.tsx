import { Button } from '@astryxdesign/core/Button';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { CanvasGlyph, VideoEditorGlyph } from '../../../components/icons/index.js';
import type { StudioProjectView } from '../model/project-view.js';
import { CLOSING_COPY, SAVING_COPY } from '../runtime/workspace-draft.js';
/** S7 state presentation; full design chrome is assembled by S8. */
export function CanvasViewStatus({ view, opening, failure, retry, refusal, onClose, noun = 'canvas' }: {
  view: StudioProjectView;
  opening: boolean;
  failure: boolean;
  retry: () => void;
  /** Scoped admission refusal copy; the default description stays when absent. */
  refusal?: string | null;
  /** Closes this canvas's tab: the way out of a pane that cannot open. */
  onClose?: () => void;
  /** What the pane holds, for its copy: the canvas, or the video in the editor. */
  noun?: string;
}) {
  if (refusal === SAVING_COPY || refusal === CLOSING_COPY) {
    return <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <LoadingIndicator label={refusal} labelClassName="type-caption text-muted-foreground" />
    </div>;
  }
  const emptyIcon = noun === 'video' ? VideoEditorGlyph : CanvasGlyph;
  if (view.state === 'missing') {
    return <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <EmptyStateCard icon={emptyIcon} className="pointer-events-auto bg-canvas-panel!"
        title={`This ${noun} is no longer here.`} description="It was removed or replaced, so it can't be opened again."
        action={onClose && <Button label={`Close ${noun}`} size="sm" variant="secondary" onClick={onClose} />} />
    </div>;
  }
  if (failure || view.state === 'failed') {
    const description = refusal ?? 'Try opening it again.';
    return <>
      <ErrorNotice title={`This ${noun} couldn't open.`} description={description} action={{ label: 'Try again', onClick: retry }} />
      <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <EmptyStateCard icon={emptyIcon} className="pointer-events-auto bg-canvas-panel!"
          title={`This ${noun} couldn't open.`} description={description}
          action={<div className="flex items-center gap-2">
            <Button label="Try again" size="sm" variant="secondary" onClick={retry} />
            {onClose && <Button label={`Close ${noun}`} size="sm" variant="ghost" onClick={onClose} />}
          </div>} />
      </div>
    </>;
  }
  if (view.state === 'loading' || opening) {
    return <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <LoadingIndicator label={`Loading ${noun}`} visuallyHidden />
    </div>;
  }
  if (view.state === 'reconnecting') {
    return <div className="pointer-events-none absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-pill border border-border bg-canvas-panel px-3 py-2 shadow-canvas-panel">
      <LoadingIndicator label={`Reconnecting to the ${noun} engine…`} labelClassName="type-caption text-muted-foreground" />
    </div>;
  }
  if (view.saveError) return <ErrorNotice title={view.saveError} />;
  return null;
}
