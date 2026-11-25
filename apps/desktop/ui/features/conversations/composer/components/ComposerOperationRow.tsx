import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import type { ComposerOperationStatus } from '../model/operation-status.js';
import { SHELL_LABEL, type ToolRowParts } from '../model/tool-row-parts.js';
import { ComposerOperationActions } from './ComposerOperationActions.js';

const chipClass = 'inline-block h-5 min-w-0 truncate rounded-sm bg-muted px-1.5 leading-5 type-mono text-muted-foreground shadow-inset-hairline';

function Leading({ status }: { status: ComposerOperationStatus }) {
  if (status.state === 'working') return <LoadingIndicator label={status.label} visuallyHidden />;
  const tone = status.state === 'completed' ? 'bg-success' : 'bg-muted-foreground/50';
  return <span aria-hidden="true" className={`mx-[5px] size-1.5 shrink-0 rounded-pill ${tone}`} />;
}

/** The running step is its command next to the spinner; any other state is one plain line. */
function Summary({ status, step }: { status: ComposerOperationStatus; step: ToolRowParts | null }) {
  if (step) {
    return <>
      {step.label !== SHELL_LABEL && <span className="shrink-0 type-caption font-medium text-muted-foreground">{step.label}</span>}
      {step.chip && <span title={step.chip} className={chipClass}>{step.chip}</span>}
    </>;
  }
  return <>
    <span className="shrink-0 type-caption font-medium text-foreground">{status.label}</span>
    {status.detail && <span className="min-w-0 truncate type-caption text-muted-foreground">{status.detail}</span>}
  </>;
}

/**
 * The one always-visible line: it names the current state, toggles the drawer above it,
 * and keeps its follow-up actions out of sight until the row is hovered or focused.
 */
export function ComposerOperationRow({ status, step, open, canExpand, panelId, onToggle, toggleRef }: {
  status: ComposerOperationStatus;
  step: ToolRowParts | null;
  open: boolean;
  canExpand: boolean;
  panelId: string;
  onToggle: () => void;
  toggleRef: React.Ref<HTMLButtonElement>;
}) {
  const retryAction = status.actions.find((action) => action.kind === 'retry');
  return <div className="group/row flex h-9 shrink-0 items-center pr-1">
    {status.state === 'failed' && (
      <ErrorNotice
        title={status.label}
        description={status.detail ?? undefined}
        action={retryAction ? { label: retryAction.label, onClick: retryAction.onClick } : undefined}
      />
    )}
    <button ref={toggleRef} type="button" onClick={onToggle} disabled={!canExpand}
      aria-expanded={canExpand ? open : undefined} aria-controls={canExpand ? panelId : undefined}
      title={status.detail ?? undefined}
      className="interactive-surface flex h-full min-w-0 flex-1 items-center gap-2 px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default">
      <span className="flex min-w-0 flex-1 items-center gap-2" role="status" aria-live="polite">
        <Leading status={status} />
        <Summary status={status} step={step} />
        {status.thumbnails?.slice(0, 3).map((thumbnail, index) =>
          <img key={index} src={thumbnail.src} alt={thumbnail.alt}
            className="size-5 shrink-0 rounded-sm bg-muted object-cover" />)}
      </span>
    </button>
    <ComposerOperationActions actions={status.actions} always={status.state === 'failed'} />
    {canExpand && <button type="button" tabIndex={-1} aria-hidden="true" onClick={onToggle}
      className="interactive-surface flex size-6 shrink-0 items-center justify-center text-muted-foreground">
      <svg viewBox="0 0 16 16" className={'size-3 transition-transform motion-reduce:transition-none ' + (open ? '' : 'rotate-180')}
        fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6l4 4 4-4" /></svg>
    </button>}
  </div>;
}
