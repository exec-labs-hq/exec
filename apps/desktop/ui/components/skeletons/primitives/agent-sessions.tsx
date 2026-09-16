import React from 'react';

import { SkeletonCircle, SkeletonLine } from './atoms.js';

export function AgentSessionsSkeleton(): React.JSX.Element {
  return (
    <div className="flex flex-col divide-y divide-border px-2" role="status">
      <p className="sr-only">Loading agent sessions</p>
      <div aria-hidden="true" className="flex flex-col divide-y divide-border">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="flex items-center gap-2.5 py-2.5 px-1">
            <SkeletonCircle size={28} index={i * 2} />
            <div className="min-w-0 flex-1">
              <SkeletonLine width={i % 2 === 0 ? '55%' : '70%'} height={13} radius={1} index={i * 2 + 1} />
              <div className="mt-1"><SkeletonLine width={i % 2 === 0 ? '80%' : '65%'} height={11} radius={1} index={i * 2 + 2} /></div>
            </div>
            <SkeletonLine width={35} height={11} radius={1} index={i * 2 + 3} />
          </div>
        ))}
      </div>
    </div>
  );
}
