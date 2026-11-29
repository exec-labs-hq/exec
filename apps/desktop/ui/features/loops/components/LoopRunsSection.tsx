import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { ClockGlyph, LoopGlyph, PriorityUrgentGlyph } from '../../../components/icons/index.js';
import { on } from '../../../platform/tauri/events.js';
import { onSshHostsChanged } from '../../../platform/tauri/hosts.js';
import { loopGet } from '../api/runs.js';
import type { LoopRun } from '../model/loop-run.js';
import { filterRuns, groupRunsByDay, runNeedsYou, type RunTab } from '../model/run-history.js';
import { LoopCardGroup } from './LoopCardGroup.js';
import { LoopRunHistoryRow } from './LoopRunHistoryRow.js';
import { LoopRunTabs, type LoopRunTab } from './LoopRunTabs.js';

const PANEL_ID = 'loop-run-history-panel';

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
  const [tab, setTab] = useState<RunTab>('all');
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
    const offLoops = on('exec://loops-changed', () => void read());
    const offHosts = onSshHostsChanged(() => void read());
    const timer = window.setInterval(() => void read(), 5000);
    return () => {
      ++generation.current; reading.current = false; window.clearInterval(timer);
      void offLoops.then((unlisten) => unlisten()).catch(() => undefined);
      void offHosts.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [read]);

  const visible = filterRuns(runs, tab);
  const needsYou = runs.filter(runNeedsYou).length;
  const tabs: readonly LoopRunTab<RunTab>[] = [
    // A count is only honest once every page is loaded.
    { id: 'all', label: 'All runs', icon: LoopGlyph, ...(cursor ? {} : { count: runs.length }) },
    { id: 'needs_you', label: 'Needs you', icon: PriorityUrgentGlyph, ...(cursor ? {} : { count: needsYou }), urgent: true },
  ];

  return (
    <section className="mt-2 space-y-4" aria-label="Run history">
      <LoopRunTabs label="Run views" tabs={tabs} active={tab} panelId={PANEL_ID} onChange={setTab} />
      {error && (
        <ErrorNotice
          title={error}
          action={{ label: 'Try again', onClick: () => read() }}
        />
      )}
      <div
        id={PANEL_ID}
        role="tabpanel"
        aria-labelledby={`${PANEL_ID}-tab-${tab}`}
        tabIndex={0}
        className="space-y-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {loading && runs.length === 0 ? (
          <div role="status" className="rounded-card border border-border bg-card/40 px-4 py-6 text-center type-caption text-muted-foreground">
            Loading run history...
          </div>
        ) : visible.length === 0 && !error ? (
          <div className="flex flex-col items-center gap-2 rounded-card border border-border bg-card/40 px-4 py-8 text-center">
            <span className="flex size-8 items-center justify-center rounded-sm bg-muted/60 text-muted-foreground">
              <Icon icon={ClockGlyph} size="xsm" color="inherit" />
            </span>
            <p className="type-caption text-muted-foreground">{emptyCopy(tab, runs.length > 0, cursor !== null, scheduled)}</p>
          </div>
        ) : null}
        {groupRunsByDay(visible).map((group) => (
          <LoopCardGroup key={group.key} title={group.label}>
            {group.runs.map((run) => (
              <LoopRunHistoryRow key={run.id} run={run} onOpenRun={onOpenRun} />
            ))}
          </LoopCardGroup>
        ))}
        {cursor && (
          <div className="flex justify-center">
            <Button label="Load older Runs" size="sm" variant="secondary" isDisabled={loading} onClick={() => void read(cursor)} />
          </div>
        )}
      </div>
    </section>
  );
}

function emptyCopy(tab: RunTab, hasRuns: boolean, hasOlder: boolean, scheduled: boolean): string {
  if (tab === 'needs_you' && hasRuns) {
    return hasOlder ? 'Nothing in the loaded Runs. Load older Runs to keep looking.' : 'Nothing is waiting on you.';
  }
  return scheduled ? 'No Runs yet. Use Run now or wait for the schedule.' : 'No Runs yet. Use Run now to start it.';
}
