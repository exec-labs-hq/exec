import { Card } from '@astryxdesign/core/Card';

import type { MemoryHit, MemoryStatsPayload } from '../model/contracts.js';
import { formatBytes } from '../model/presentation.js';

/** Compact service counts stay independent from the list filtering state. */
export function MemoryStats({
  hits,
  stats,
}: {
  hits: MemoryHit[];
  stats: MemoryStatsPayload['stats'];
}): React.JSX.Element {
  const standingCount = hits.filter((hit) => hit.kind === 'standing_context').length;
  const pinnedCount = hits.filter((hit) => hit.tags.includes('pinned')).length;

  return (
    <section className="grid grid-cols-2 gap-2 md:grid-cols-4">
      <StatsCard label="Standing context" value={`${standingCount}`} />
      <StatsCard label="Pinned" value={`${pinnedCount}`} />
      <StatsCard label="Nodes" value={`${stats.nodeCount}`} />
      <StatsCard label="WAL" value={formatBytes(stats.walBytes)} />
    </section>
  );
}

export function MemoryFooter({
  stats,
}: {
  stats: MemoryStatsPayload['stats'];
}): React.JSX.Element {
  return (
    <footer className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 font-mono text-[11px] text-muted-foreground">
      <span>{stats.edgeCount} edges</span>
      <span>snapshot {formatBytes(stats.snapshotBytes)}</span>
      <span>{stats.codeIndexWorkspaces} code indexes</span>
      <span>cache {stats.queryCacheHits}h / {stats.queryCacheMisses}m</span>
    </footer>
  );
}

function StatsCard({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <Card className="px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-mono text-sm text-foreground">{value}</p>
    </Card>
  );
}
