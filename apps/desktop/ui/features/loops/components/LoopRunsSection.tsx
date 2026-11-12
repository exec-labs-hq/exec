import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { SemanticToken } from '../../../components/SemanticToken.js';
import { ClockGlyph, LoopGlyph } from '../../../components/icons/index.js';
import { on } from '../../../platform/tauri/events.js';
import { loopGet } from '../api/runs.js';
import type { LoopRun } from '../model/loop-run.js';
import { formatMoment } from '../model/loop-time-formatters.js';
import { LoopRunHistoryRow } from './LoopRunHistoryRow.js';
import { SectionHeading } from './LoopSurfaceState.js';

export function LoopRunsSection({
  loopId,
  scheduled = true,
  onOpenRun,
}: {
  loopId: string;
  scheduled?: boolean;
  onOpenRun?: (runId: string) => void;
}): React.JSX.Element {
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
    if (reading.current) { if (!after) refreshQueued.current = true; return; }
    reading.current = true;
    const epoch = generation.current;
    setLoading(true);
    try {
      const result = await loopGet(loopId, after);
      if (epoch !== generation.current) return;
      setRuns((old) => after
        ? [...old, ...result.runs.items.filter((run) => !old.some((item) => item.id === run.id))]
        : [...result.runs.items, ...old.filter((run) => !result.runs.items.some((item) => item.id === run.id))]);
      if (after) loadedOlder.current = true;
      if (after || !loadedOlder.current) setCursor(result.runs.nextCursor);
      setError(null);
    } catch {
      if (epoch === generation.current) setError("Couldn't load Runs.");
    } finally {
      if (epoch === generation.current) {
        reading.current = false;
        setLoading(false);
        if (refreshQueued.current) { refreshQueued.current = false; void latestRead.current(); }
      }
    }
  }, [loopId]);

  latestRead.current = read;
  useEffect(() => {
    loadedOlder.current = false; refreshQueued.current = false;
    ++generation.current; reading.current = false; setRuns([]); setCursor(null); void read();
    const off = on('exec://loops-changed', () => void read());
    const timer = window.setInterval(() => void read(), 5000);
    return () => {
      ++generation.current; reading.current = false; window.clearInterval(timer);
      void off.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [read]);

  const groups = new Map<string, LoopRun[]>();
  for (const run of runs) {
    const key = run.pursuitId ?? run.id;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }

  return (
    <section className="mt-2 space-y-3" aria-label="Run history">
      <SectionHeading title="Run history">
        {runs.length > 0 && <SemanticToken tone="neutral" label={String(runs.length)} />}
      </SectionHeading>
      {error && (
        <Banner
          status="error"
          title={error}
          endContent={<Button label="Try again" size="sm" variant="secondary" onClick={() => void read()} />}
        />
      )}
      {loading && runs.length === 0 ? (
        <div role="status" className="rounded-card border border-border bg-card/40 px-4 py-6 text-center text-[12.5px] text-muted-foreground">
          Loading run history...
        </div>
      ) : runs.length === 0 && !error ? (
        <div className="flex flex-col items-center gap-2 rounded-card border border-border bg-card/40 px-4 py-8 text-center">
          <span className="flex size-8 items-center justify-center rounded-sm bg-muted/60 text-muted-foreground">
            <Icon icon={ClockGlyph} size="xsm" color="inherit" />
          </span>
          <p className="text-[12.5px] text-muted-foreground">
            {scheduled ? 'No Runs yet. Use Run now or wait for the schedule.' : 'No Runs yet. Use Run now to start it.'}
          </p>
        </div>
      ) : null}
      {[...groups].map(([id, items]) => (
        <div key={id} className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
          <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/20 px-4 py-2 text-[11.5px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground/80">
              <Icon icon={LoopGlyph} size="xsm" color="inherit" />
              <span>Pursuit - {formatMoment(items[items.length - 1]?.createdAtMs ?? null)}</span>
            </span>
            <span className="tabular-nums">{items.length} {items.length === 1 ? 'Run' : 'Runs'}</span>
          </div>
          <ul className="divide-y divide-border">
            {items.map((run) => (
              <LoopRunHistoryRow key={run.id} run={run} onOpenRun={onOpenRun} />
            ))}
          </ul>
        </div>
      ))}
      {cursor && (
        <div className="flex justify-center pt-1">
          <Button label="Load older Runs" size="sm" variant="secondary" isDisabled={loading} onClick={() => void read(cursor)} />
        </div>
      )}
    </section>
  );
}
