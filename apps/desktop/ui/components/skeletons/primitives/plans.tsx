import React from 'react';

import { SkeletonCircle, SkeletonLine } from './atoms.js';

export function PlanBoardSkeleton(): React.JSX.Element {
  const lanes = [
    { title: 'Draft', count: 1 },
    { title: 'Blocked', count: 1 },
    { title: 'In progress', count: 2 },
    { title: 'Done', count: 2 },
  ];
  return (
    <div className="flex h-full min-h-0 flex-1 overflow-x-auto p-6" role="status">
      <p className="sr-only">Loading plans</p>
      <div aria-hidden="true" className="flex h-full min-w-full gap-4">
        {lanes.map((lane, laneIdx) => (
          <div key={lane.title} className="flex w-72 shrink-0 flex-col gap-3">
            <div className="flex items-center justify-between px-1 py-1">
              <div className="flex items-center gap-2">
                <SkeletonCircle size={14} index={laneIdx} />
                <SkeletonLine width={80} height={13} radius={1} index={laneIdx + 1} />
              </div>
              <SkeletonLine width={22} height={16} radius="rounded" index={laneIdx + 2} />
            </div>
            <div className="flex flex-col gap-2.5">
              {Array.from({ length: lane.count }).map((_, cardIdx) => {
                const baseIdx = laneIdx * 4 + cardIdx * 2;
                return (
                  <div key={cardIdx} className="flex flex-col gap-2.5 rounded-card border border-border bg-card/60 p-3.5 shadow-inset-hairline">
                    <div className="flex items-center justify-between gap-2">
                      <SkeletonLine width="65%" height={14} radius={1} index={baseIdx} />
                      <SkeletonCircle size={14} index={baseIdx + 1} />
                    </div>
                    <SkeletonLine width="90%" height={11} radius={1} index={baseIdx + 2} />
                    <div className="flex items-center justify-between pt-1">
                      <SkeletonLine width={64} height={18} radius="rounded" index={baseIdx + 3} />
                      <SkeletonLine width={40} height={11} radius={1} index={baseIdx + 4} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PlanListSkeleton(): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-6 py-4" role="status">
      <p className="sr-only">Loading plans</p>
      <div aria-hidden="true" className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3">
            <SkeletonCircle size={16} index={i} />
            <div className="min-w-0 flex-1">
              <SkeletonLine width={i % 2 === 0 ? '45%' : '60%'} height={14} radius={1} index={i + 1} />
              <div className="mt-1.5"><SkeletonLine width={i % 2 === 0 ? '25%' : '35%'} height={11} radius={1} index={i + 2} /></div>
            </div>
            <SkeletonLine width={70} height={20} radius="rounded" index={i + 3} />
            <SkeletonLine width={50} height={12} radius={1} index={i + 4} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function PlanChecklistSkeleton(): React.JSX.Element {
  const widths = ['80%', '65%', '90%', '72%'];
  return (
    <div className="flex flex-col divide-y divide-border" role="status">
      <p className="sr-only">Loading checklist</p>
      <div aria-hidden="true" className="flex flex-col">
        {widths.map((w, i) => (
          <div key={i} className="flex items-center gap-2.5 px-3 py-2.5">
            <SkeletonLine width={14} height={14} radius={1} index={i} />
            <SkeletonLine width={w} height={12} radius={1} index={i + 1} />
          </div>
        ))}
      </div>
    </div>
  );
}
