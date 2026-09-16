import { Skeleton } from '@astryxdesign/core/Skeleton';

import type { UsageSourceStatus } from '../model/view.js';

/** A dense, path-free list of the enabled agents checked for local history. */
export function UsageCoverageList({
  sources,
  loading = false,
}: {
  sources?: readonly UsageSourceStatus[];
  loading?: boolean;
}): React.JSX.Element {
  if (loading) {
    return (
      <div className="space-y-2 px-2 py-1">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} width={index === 1 ? 240 : 180} height={13} radius={1} index={index} />
        ))}
      </div>
    );
  }
  if (!sources || sources.length === 0) {
    return <p className="px-2 py-1 type-micro text-muted-foreground">No coding agents are enabled.</p>;
  }
  return (
    <ul aria-label="Agent coverage">
      {sources.map((source) => (
        <li key={source.id} className="border-b border-border px-2 py-2 last:border-b-0">
          <p className="type-caption font-medium text-foreground">{source.harness}</p>
          <p className="mt-0.5 type-micro text-muted-foreground">{source.description}</p>
        </li>
      ))}
    </ul>
  );
}
