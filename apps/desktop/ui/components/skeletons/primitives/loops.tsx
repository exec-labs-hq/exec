import React from 'react';

import { SkeletonCircle, SkeletonLine } from './atoms.js';

export function LoopsGridSkeleton(): React.JSX.Element {
  return (
    <div className="w-full px-6 py-4" role="status">
      <p className="sr-only">Loading Loops</p>
      <div aria-hidden="true" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex flex-col gap-3 rounded-card border border-border bg-card/60 p-4 shadow-inset-hairline">
            <div className="flex items-center justify-between">
              <SkeletonLine width={75} height={18} radius="rounded" index={i * 3} />
              <SkeletonCircle size={8} index={i * 3 + 1} />
            </div>
            <div className="flex flex-col gap-2">
              <SkeletonLine width={i % 2 === 0 ? '70%' : '85%'} height={15} radius={1} index={i * 3 + 2} />
              <SkeletonLine width="95%" height={11} radius={1} index={i * 3 + 3} />
              <SkeletonLine width="60%" height={11} radius={1} index={i * 3 + 4} />
            </div>
            <div className="flex items-center justify-between border-t border-border pt-3 mt-1">
              <SkeletonLine width={90} height={12} radius={1} index={i * 3 + 5} />
              <SkeletonLine width={45} height={11} radius={1} index={i * 3 + 6} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
