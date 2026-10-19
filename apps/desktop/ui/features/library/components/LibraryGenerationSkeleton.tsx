import { Skeleton } from '@astryxdesign/core/Skeleton';

export function LibraryGenerationSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading generated media" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="overflow-hidden rounded-card border border-border bg-card">
          <div className="aspect-[4/3] bg-muted"><Skeleton width="100%" height="100%" radius={0} index={index} /></div>
          <div className="space-y-3 p-3"><Skeleton width="70%" height={14} index={index + 1} /><Skeleton width="40%" height={12} index={index + 2} /></div>
        </div>
      ))}
    </div>
  );
}
