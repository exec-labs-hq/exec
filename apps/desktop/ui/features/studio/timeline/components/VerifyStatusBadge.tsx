import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { TimelineVerifyFinding } from 'exec-video/model';
import { AnchoredPopover } from '../../../../components/AnchoredPopover.js';
import { SemanticToken } from '../../../../components/SemanticToken.js';
import { PriorityUrgentGlyph, ResolveThreadGlyph, WarningGlyph } from '../../../../components/icons/index.js';
import type { PopoverPlacement } from '../model/popover-placement.js';
import { VerifyFindingsPanel } from './VerifyFindingsPanel.js';

export interface VerifyStatusBadgeProps {
  readonly clipCount: number;
  readonly findings: readonly TimelineVerifyFinding[];
  /** Shows the status icon alone; the text stays available to assistive technology. */
  readonly compact?: boolean;
  readonly placement?: PopoverPlacement;
}

export function VerifyStatusBadge({ clipCount, findings, compact = false, placement = 'below' }: VerifyStatusBadgeProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (findings.length === 0) setOpen(false);
  }, [findings.length]);

  if (findings.length === 0) {
    if (clipCount === 0 && compact) return null;
    return (
      <span data-testid="timeline-verify-status" className="inline-flex shrink-0 items-center">
        {compact ? (
          <span className="inline-flex size-6 items-center justify-center rounded-sm border border-border bg-muted text-success">
            <Icon icon={ResolveThreadGlyph} size="xsm" color="inherit" />
            <span className="sr-only">Ready</span>
          </span>
        ) : (
          <SemanticToken tone={clipCount === 0 ? 'neutral' : 'success'} size="sm" label={clipCount === 0 ? 'Empty' : 'Ready'} />
        )}
      </span>
    );
  }

  const errors = findings.filter((f) => f.level === 'error');
  const warnings = findings.filter((f) => f.level === 'warn');
  const label = errors.length > 0
    ? `${errors.length} ${errors.length === 1 ? 'issue' : 'issues'}`
    : `${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}`;
  const toneClass = errors.length > 0
    ? 'border-destructive/30 bg-destructive/10 text-destructive'
    : 'border-warning/25 bg-warning/10 text-warning';

  return (
    <div className="inline-flex shrink-0 items-center">
      <button
        ref={buttonRef}
        type="button"
        data-testid="timeline-verify-status"
        aria-label={`Timeline check: ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-sm border px-2 type-micro tabular-nums interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${toneClass}`}
      >
        <Icon icon={errors.length > 0 ? PriorityUrgentGlyph : WarningGlyph} size="xsm" color="inherit" />
        <span className={compact ? 'sr-only' : undefined}>{label}</span>
      </button>
      <AnchoredPopover
        open={open}
        anchor={buttonRef}
        label="Timeline checks"
        width={288}
        placement={placement}
        onClose={() => setOpen(false)}
        className="overflow-hidden"
      >
        <VerifyFindingsPanel findings={findings} />
      </AnchoredPopover>
    </div>
  );
}
