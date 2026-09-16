import React from 'react';

import { SkeletonLine } from './atoms.js';

export function ThreadTranscriptSkeleton({ className = '' }: { className?: string } = {}): React.JSX.Element {
  return (
    <div className={`flex min-w-0 flex-col gap-3 py-3 ${className}`} role="status">
      <p className="sr-only">Loading conversation</p>
      <div aria-hidden="true" className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="ml-auto w-full max-w-[480px] rounded-card border border-border bg-card/60 px-3 py-2.5 shadow-inset-hairline">
            <SkeletonLine width="85%" height={13} radius={1} index={0} />
            <div className="mt-2"><SkeletonLine width="55%" height={13} radius={1} index={1} /></div>
          </div>
        </div>
        <div className="flex max-w-[680px] flex-col gap-2 py-1">
          <SkeletonLine width="92%" height={13} radius={1} index={2} />
          <SkeletonLine width="88%" height={13} radius={1} index={3} />
          <SkeletonLine width="65%" height={13} radius={1} index={4} />
          <div className="mt-2 flex flex-col gap-2">
            <SkeletonLine width="95%" height={13} radius={1} index={5} />
            <SkeletonLine width="80%" height={13} radius={1} index={6} />
            <SkeletonLine width="42%" height={13} radius={1} index={7} />
          </div>
        </div>
      </div>
    </div>
  );
}
