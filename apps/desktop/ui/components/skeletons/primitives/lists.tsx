import React from 'react';

import { SkeletonCircle, SkeletonLine } from './atoms.js';

export function MemoryListSkeleton({ count = 4 }: { count?: number }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2" role="status">
      <p className="sr-only">Searching local memory</p>
      <div aria-hidden="true" className="flex flex-col gap-2">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-card border border-border bg-card/60 p-3 shadow-inset-hairline">
            <div className="flex items-center gap-2">
              <SkeletonLine width={55} height={16} radius="rounded" index={i * 3} />
              <SkeletonLine width={70} height={11} radius={1} index={i * 3 + 1} />
            </div>
            <SkeletonLine width={i % 2 === 0 ? '85%' : '70%'} height={14} radius={1} index={i * 3 + 2} />
            <SkeletonLine width="50%" height={11} radius={1} index={i * 3 + 3} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function NotificationListSkeleton({
  count = 4,
  dense = false,
}: {
  count?: number;
  dense?: boolean;
}): React.JSX.Element {
  return (
    <div className="flex flex-col" role="status">
      <p className="sr-only">Loading notifications</p>
      <div aria-hidden="true" className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className={`flex items-start gap-3 px-3.5 ${dense ? 'py-2' : 'py-2.5'}`}>
            <span className="mt-[7px] flex h-1.5 w-1.5 shrink-0 items-center"><SkeletonCircle size={6} index={i * 3} /></span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <SkeletonLine width={i % 2 === 0 ? '55%' : '70%'} height={13} radius={1} index={i * 3 + 1} />
                <SkeletonLine width={45} height={10} radius={1} index={i * 3 + 2} />
              </div>
              <div className="mt-1"><SkeletonLine width={i % 2 === 0 ? '40%' : '30%'} height={11} radius={1} index={i * 3 + 3} /></div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
              <SkeletonLine width={30} height={11} radius={1} index={i * 3 + 4} />
              <SkeletonLine width={50} height={22} radius="rounded" index={i * 3 + 5} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
