import { findingRows } from '../model/finding-copy.js';
import type { TimelineVerifyFinding } from 'exec-video/model';

/** The timeline check result: one quiet row per finding, errors first, with a status tick and the clip it is about. */
export function VerifyFindingsPanel({ findings }: { readonly findings: readonly TimelineVerifyFinding[] }) {
  const rows = findingRows(findings);
  const errors = rows.filter((row) => row.level === 'error').length;
  return (
    <>
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="type-caption font-medium text-foreground">Timeline check</span>
        <span className="type-micro text-muted-foreground tabular-nums">
          {errors > 0 ? `${errors} to fix` : 'Nothing blocking'}
          {rows.length > errors ? ` - ${rows.length - errors} to review` : ''}
        </span>
      </div>
      <ul className="max-h-64 overflow-y-auto quiet-scrollbar divide-rows py-1">
        {rows.map((row) => (
          <li key={row.key} className="flex gap-2.5 px-3 py-2">
            <span aria-hidden className={`mt-1 h-3 w-0.5 shrink-0 rounded-pill ${row.level === 'error' ? 'bg-destructive' : 'bg-warning'}`} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 type-caption text-foreground">
                <span className="sr-only">{row.level === 'error' ? 'Error: ' : 'Warning: '}</span>
                <span className="truncate">{row.title}</span>
              </p>
              <p className="type-micro text-muted-foreground">{row.detail}</p>
            </div>
            {row.clips.length > 0 && (
              <code className="mt-0.5 shrink-0 self-start rounded-sm bg-muted px-1.5 py-0.5 type-mono text-muted-foreground tabular-nums" title={row.clips.join(', ')}>
                {row.clips.length === 1 ? row.clips[0] : `${row.clips.length} clips`}
              </code>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
