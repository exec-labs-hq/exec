import { useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { TimelineVerifyFinding } from 'exec-video/model';
import { DOCK_POPOVER_WIDTH } from '../model/layout.js';

export interface VerifyStatusBadgeProps {
  readonly clipCount: number;
  readonly findings: readonly TimelineVerifyFinding[];
}

export function VerifyStatusBadge({ clipCount, findings }: VerifyStatusBadgeProps) {
  const [open, setOpen] = useState(false);

  if (clipCount === 0 && findings.length === 0) {
    return (
      <span
        data-testid="timeline-verify-status"
        className="inline-flex items-center gap-1 rounded-sm border border-border bg-muted px-1.5 py-0.5 type-micro text-muted-foreground"
      >
        Empty
      </span>
    );
  }

  const errors = findings.filter((f) => f.level === 'error');
  const warnings = findings.filter((f) => f.level === 'warn');

  const label =
    errors.length > 0
      ? `${errors.length} ${errors.length === 1 ? 'issue' : 'issues'}`
      : warnings.length > 0
        ? `${warnings.length} ${warnings.length === 1 ? 'warning' : 'warnings'}`
        : 'Ready';

  const toneClass =
    errors.length > 0
      ? 'border-destructive/40 bg-destructive/10 text-destructive'
      : warnings.length > 0
        ? 'border-border-strong bg-muted text-act'
        : 'border-border bg-muted text-success';

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        data-testid="timeline-verify-status"
        aria-label={`Timeline check: ${label}`}
        aria-expanded={findings.length > 0 ? open : undefined}
        onClick={() => {
          if (findings.length > 0) setOpen((v) => !v);
        }}
        className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 type-micro transition-colors duration-(--duration-fast) ${toneClass}`}
      >
        {errors.length > 0 ? (
          <AlertCircle size={10} />
        ) : warnings.length > 0 ? (
          <AlertTriangle size={10} />
        ) : (
          <CheckCircle2 size={10} />
        )}
        <span>{label}</span>
      </button>

      {open && findings.length > 0 && (
        <div
          role="dialog"
          aria-label="Timeline check findings"
          style={{ width: `${DOCK_POPOVER_WIDTH}px` }}
          className="absolute top-full left-0 z-40 mt-1 max-h-48 overflow-y-auto rounded-card border border-border bg-floating-panel p-2 shadow-floating"
        >
          <ul className="flex flex-col gap-1">
            {findings.map((finding, idx) => (
              <li
                key={`${finding.code}-${finding.clip ?? idx}`}
                className="flex items-start gap-1.5 rounded-compact-control px-1 py-0.5 type-micro"
              >
                {finding.level === 'error' ? (
                  <AlertCircle size={11} className="mt-0.5 shrink-0 text-destructive" />
                ) : (
                  <AlertTriangle size={11} className="mt-0.5 shrink-0 text-act" />
                )}
                <span className="text-foreground">{finding.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
