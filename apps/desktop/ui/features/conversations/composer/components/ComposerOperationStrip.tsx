import { useEffect, useId, useRef, useState } from 'react';
import type { ComposerOperationStatus } from '../model/operation-status.js';
import { toolRowParts } from '../model/tool-row-parts.js';
import { ComposerOperationDecision } from './ComposerOperationDecision.js';
import { ComposerOperationRow } from './ComposerOperationRow.js';
import { ComposerOperationSteps } from './ComposerOperationSteps.js';

/**
 * One attached surface. Its last line is always visible and toggles a drawer of steps that
 * grows upward out of it. A pending question takes the place of that line until it is
 * answered, then the line returns.
 */
export function ComposerOperationStrip({ status, layout = 'docked' }: {
  status: ComposerOperationStatus | null;
  layout?: 'docked' | 'inline';
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const present = status !== null;
  useEffect(() => { if (!present) setOpen(false); }, [present]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  if (!status) return null;
  // While working, the latest step is the row itself, so the drawer holds only the steps before it.
  const items = status.activities.items;
  const latest = items.at(-1);
  const asStep = status.summaryMode !== 'phase' && status.state === 'working' && !status.decision && latest !== undefined;
  const log = asStep ? { ...status.activities, items: items.slice(0, -1) } : status.activities;
  const canExpand = !status.decision && (log.items.length > 0 || log.omitted > 0);
  const expanded = open && canExpand;
  return <div ref={root} role="group" aria-label={status.progressLabel ?? 'Document progress'}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || !expanded) return;
      event.stopPropagation();
      setOpen(false);
      toggle.current?.focus();
    }}
    className={'relative -mb-px h-9 self-stretch ' + (layout === 'docked' ? 'mx-3' : '')}>
    <div className={'absolute inset-x-0 bottom-px flex flex-col overflow-hidden rounded-t-card border border-b-0 border-border-strong bg-card '
      + (expanded ? 'shadow-floating' : '')}>
      <div id={panelId} inert={!expanded}
        className={'grid transition-[grid-template-rows] duration-(--duration-medium) ease-(--motion-ease-standard) motion-reduce:transition-none '
          + (expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
        <div className="min-h-0 overflow-hidden">
          <ComposerOperationSteps log={log} working={status.state === 'working'} />
        </div>
      </div>
      {status.decision
        ? <ComposerOperationDecision key={status.decision.nativeRequestId} decision={status.decision} onRespond={status.onRespond} />
        : <ComposerOperationRow status={status} step={asStep ? toolRowParts(latest.label, latest.detail) : null}
          open={expanded} canExpand={canExpand} panelId={panelId} toggleRef={toggle} onToggle={() => setOpen(!expanded)} />}
    </div>
  </div>;
}
