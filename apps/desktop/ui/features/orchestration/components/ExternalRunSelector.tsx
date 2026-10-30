import type { RunView } from '../model/contracts.js';

/** Lists every live owner in this checkout, including simultaneous external connections. */
export function ExternalRunSelector({ runs, selected, onSelect }: {
  runs: readonly RunView[];
  selected: RunView;
  onSelect: (runId: string) => void;
}): React.JSX.Element | null {
  if (!runs.some((run) => run.externalSessionId) || runs.length < 2) return null;
  return <label className="flex items-center gap-2 border-b border-border px-3 py-2 type-caption text-muted-foreground">
    Run
    <select aria-label="Active run" value={selected.runId} onChange={(event) => onSelect(event.target.value)} className="min-w-0 flex-1 rounded-sm border border-border bg-card px-2 py-1 text-foreground">
      {runs.map((run) => <option key={run.runId} value={run.runId}>{run.externalClientLabel ?? run.parentTitle} · {new Date(run.createdAtMs).toLocaleTimeString()}</option>)}
    </select>
  </label>;
}
