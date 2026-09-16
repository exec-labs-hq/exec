import { Skeleton } from '@astryxdesign/core/Skeleton';

/** Loading layout matching the Usage overview's established container rhythm. */
export function UsageOverviewHeroSkeleton(): React.JSX.Element {
  return (
    <section
      aria-label="Usage overview"
      role="status"
      className="flex items-start justify-between gap-6 rounded-card border border-border bg-muted/30 px-4 py-3"
    >
      <span className="sr-only">Loading usage overview…</span>
      <div className="min-w-0 space-y-2">
        <Skeleton width={96} height={12} radius={1} index={0} />
        <div className="py-0.5"><Skeleton width={136} height={28} radius={2} index={1} /></div>
        <Skeleton width={260} height={12} radius={1} index={2} />
      </div>
      <div className="shrink-0 border-l border-border pl-5 text-right space-y-2">
        <div className="flex justify-end"><Skeleton width={88} height={12} radius={1} index={0} /></div>
        <div className="flex justify-end py-0.5"><Skeleton width={100} height={26} radius={2} index={1} /></div>
        <div className="flex justify-end"><Skeleton width={76} height={11} radius={1} index={2} /></div>
      </div>
    </section>
  );
}
