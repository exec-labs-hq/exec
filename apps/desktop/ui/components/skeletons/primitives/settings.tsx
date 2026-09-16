import React from 'react';

import { SkeletonCircle, SkeletonLine } from './atoms.js';

export function SettingsGroupSkeleton({ rows = 3 }: { rows?: number }): React.JSX.Element {
  return (
    <div className="flex flex-col" role="status">
      <p className="sr-only">Loading settings</p>
      <div aria-hidden="true" className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
        <SettingsRowSkeleton count={rows} />
      </div>
    </div>
  );
}

export function SettingsRowSkeleton({
  count = 2,
  hasAvatar = false,
}: {
  count?: number;
  hasAvatar?: boolean;
}): React.JSX.Element {
  return (
    <>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex items-center justify-between gap-4 px-3.5 py-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            {hasAvatar && <SkeletonCircle size={28} index={i * 3} />}
            <div className="min-w-0 flex-1">
              <SkeletonLine width={i === 0 ? '40%' : '55%'} height={13} radius={1} index={i * 3 + 1} />
              <div className="mt-1"><SkeletonLine width={i === 0 ? '60%' : '45%'} height={11} radius={1} index={i * 3 + 2} /></div>
            </div>
          </div>
          <SkeletonLine width={64} height={24} radius="rounded" index={i * 3 + 3} />
        </div>
      ))}
    </>
  );
}
