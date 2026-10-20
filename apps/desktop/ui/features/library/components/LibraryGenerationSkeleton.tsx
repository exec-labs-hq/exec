import { Skeleton } from '@astryxdesign/core/Skeleton';

export function LibraryGenerationSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading generated media" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="overflow-hidden rounded-sm border border-border bg-card">
          <div className="aspect-video border-b border-border/60 bg-muted/40"><Skeleton width="100%" height="100%" radius={0} index={index} /></div>
          <div className="flex items-center gap-1.5 px-2.5 py-1.5"><Skeleton width={14} height={14} radius={1} index={index + 1} /><Skeleton width="68%" height={11} radius={1} index={index + 2} /></div>
        </div>
      ))}
    </div>
  );
}
