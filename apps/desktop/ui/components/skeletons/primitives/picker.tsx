import React from 'react';

import { SkeletonCircle, SkeletonLine } from './atoms.js';

export function PickerMenuSkeleton({ count = 3 }: { count?: number }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1 p-1" role="status">
      <p className="sr-only">Loading options</p>
      <div aria-hidden="true" className="flex flex-col gap-1">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="flex h-7 w-full items-center gap-2 rounded-sm px-2">
            <SkeletonCircle size={14} index={i} />
            <SkeletonLine width={i === 0 ? '70%' : i === 1 ? '50%' : '60%'} height={12} radius={1} index={i + 1} />
          </div>
        ))}
      </div>
    </div>
  );
}
