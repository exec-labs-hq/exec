import { LoopRunHistoryRow } from './LoopRunHistoryRow.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { on } from '../../../platform/tauri/events.js';
import { loopGet } from '../api/runs.js';
import type { LoopRun } from '../model/loop-run.js';
import { formatMoment } from '../model/loop-time-formatters.js';

export function LoopRunsSection({loopId, onOpenRun}: {loopId: string; onOpenRun?: (runId: string) => void}): React.JSX.Element {
  const [runs, setRuns] = useState<LoopRun[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const reading = useRef(false);
  const loadedOlder = useRef(false);
  const refreshQueued = useRef(false);
  const latestRead = useRef<(after?: string) => Promise<void>>(async () => undefined);
  const read = useCallback(async (after?: string) => {
    if (reading.current) {if (!after) refreshQueued.current = true; return;}
    reading.current = true;
    const epoch = generation.current; setLoading(true);
    try {
      const result = await loopGet(loopId, after);
      if (epoch !== generation.current) return;
      setRuns((old) => after
        ? [...old, ...result.runs.items.filter((run) => !old.some((item) => item.id === run.id))]
        : [...result.runs.items, ...old.filter((run) => !result.runs.items.some((item) => item.id === run.id))]);
      if (after) loadedOlder.current = true;
      if (after || !loadedOlder.current) setCursor(result.runs.nextCursor); setError(null);
    } catch {if (epoch === generation.current) setError("Couldn't load Runs.");}
    finally {if (epoch === generation.current) {
      reading.current = false; setLoading(false);
      if (refreshQueued.current) {refreshQueued.current = false; void latestRead.current();}
    }}
  }, [loopId]);
  latestRead.current = read;
  useEffect(() => {
    loadedOlder.current = false; refreshQueued.current = false;
    ++generation.current; reading.current = false; setRuns([]); setCursor(null); void read();
    const off = on('exec://loops-changed', () => void read());
    const timer = window.setInterval(() => void read(), 5000);
    return () => {++generation.current; reading.current = false; window.clearInterval(timer); void off.then((unlisten) => unlisten()).catch(() => undefined);};
  }, [read]);
  const groups = new Map<string, LoopRun[]>();
  for (const run of runs) {const key = run.pursuitId ?? run.id; groups.set(key, [...(groups.get(key) ?? []), run]);}
  return <section className="mt-6 space-y-3" aria-label="Run history">
    <h2 className="text-[11.5px] font-medium text-muted-foreground">Run history</h2>
    {error && <div role="alert" className="flex items-center gap-3 text-[12px] text-destructive">{error}<Button label="Try again" size="sm" variant="secondary" onClick={() => void read()} /></div>}
    {loading && runs.length === 0 ? <p role="status" className="text-[12px] text-muted-foreground">Loading run history...</p> : runs.length === 0 && !error ? <p className="text-[12px] text-muted-foreground">No Runs yet. Use Run now or wait for the schedule.</p> : null}
    {[...groups].map(([id, items]) => <div key={id} className="overflow-hidden rounded-card border border-border bg-card/60">
      <div className="bg-muted/20 px-4 py-2 text-[11.5px] text-muted-foreground">Pursuit - {formatMoment(items[items.length - 1]?.createdAtMs ?? null)}</div>
      <ul className="divide-y divide-border">{items.map((run) => <LoopRunHistoryRow key={run.id} run={run} onOpenRun={onOpenRun} />)}</ul>
    </div>)}
    {cursor && <Button label="Load older Runs" size="sm" variant="secondary" isDisabled={loading} onClick={() => void read(cursor)} />}
  </section>;
}
