import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import type { StudioProjectView } from '../model/project-view.js';
import { CLOSING_COPY, SAVING_COPY } from '../runtime/workspace-draft.js';

const ACTION_CLASS = 'rounded-sm px-3 py-2 type-caption text-foreground interactive-surface focus-visible:ring-1 focus-visible:ring-primary';

/** S7 state presentation; full design chrome is assembled by S8. */
export function CanvasViewStatus({ view, opening, failure, retry, refusal, onClose }: {
  view: StudioProjectView;
  opening: boolean;
  failure: boolean;
  retry: () => void;
  /** Scoped admission refusal copy; the default description stays when absent. */
  refusal?: string | null;
  /** Closes this canvas's tab: the way out of a pane that cannot open. */
  onClose?: () => void;
}) {
  if (refusal === SAVING_COPY || refusal === CLOSING_COPY) {
    return <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <LoadingIndicator label={refusal} labelClassName="type-caption text-muted-foreground" />
    </div>;
  }
  const close = onClose && <button type="button" title="Close" className={ACTION_CLASS} onClick={onClose}>Close canvas</button>;
  if (view.state === 'missing') {
    // Removed or replaced: opening it again cannot succeed, so closing is the only action.
    return <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <EmptyStateCard className="pointer-events-auto bg-canvas-panel!"
        title="This canvas is no longer here." description="It was removed or replaced, so it can't be opened again." action={close} />
    </div>;
  }
  if (failure || view.state === 'failed') {
    const description = refusal ?? "Try opening it again.";
    return <>
      <ErrorNotice title="This canvas couldn't open." description={description} action={{ label: 'Try again', onClick: retry }} />
      <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <EmptyStateCard className="pointer-events-auto bg-canvas-panel!"
          title="This canvas couldn't open." description={description}
          action={<div className="flex items-center gap-1">
            <button type="button" title="Retry" className={ACTION_CLASS} onClick={retry}>Try again</button>
            {close}
          </div>} />
      </div>
    </>;
  }
  if (view.state === 'loading' || opening) {
    return <div className="pointer-events-none absolute inset-0 grid place-items-center">
      <LoadingIndicator label="Loading canvas" visuallyHidden />
    </div>;
  }
  if (view.state === 'reconnecting') {
    return <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-pill bg-canvas-panel px-3 py-2 shadow-canvas-panel">
      <LoadingIndicator label="Reconnecting to the canvas engine…" labelClassName="type-caption text-muted-foreground" />
    </div>;
  }
  if (view.saveError) return <ErrorNotice title={view.saveError} />;
  return null;
}
