import { Skeleton } from '@astryxdesign/core/Skeleton';

export function UsageDailyChartSkeleton({ height = 140 }: { height?: number }): React.JSX.Element {
  return (
    <figure role="status" aria-label="Loading daily usage chart" className="relative flex flex-col justify-between py-1">
      <span className="sr-only">Loading daily usage chart…</span>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <div className="flex items-center gap-1.5">
          <Skeleton width={88} height={22} radius="rounded" index={0} />
          <Skeleton width={68} height={22} radius="rounded" index={1} />
          <Skeleton width={56} height={22} radius="rounded" index={2} />
        </div>
        <Skeleton width={140} height={12} radius={1} index={3} />
      </div>
      <div className="relative flex select-none flex-col justify-end" style={{ height: `${height}px` }}>
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-end border-b border-border/30 pb-0.5"><Skeleton width={32} height={10} radius={1} index={0} /></div>
        <div className="pointer-events-none absolute inset-x-0 top-1/2 flex items-center justify-end border-b border-border/20 pb-0.5"><Skeleton width={26} height={10} radius={1} index={1} /></div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 border-b border-border" />
        <div className="relative z-10 mx-auto flex h-full w-full max-w-[580px] items-end gap-2.5 sm:gap-4 px-1">
          {[42, 68, 35, 88, 54, 76, 45].map((heightPercent, index) => (
            <div key={index} className="group relative flex h-full w-full flex-1 max-w-[46px] sm:max-w-[52px] flex-col items-center justify-end rounded-t-[4px] bg-muted/15">
              <div className="w-full flex-1 flex flex-col justify-end items-center" style={{ height: `${heightPercent}%` }}>
                <Skeleton width="100%" height="100%" radius={1} index={index} className="rounded-t-[4px]" />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="relative mx-auto mt-2.5 flex w-full max-w-[580px] items-center justify-between gap-2.5 sm:gap-4 px-1">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day, index) => (
          <div key={day} className="flex flex-1 flex-col items-center justify-center gap-0.5">
            <Skeleton width={24} height={10} radius={1} index={index} />
            <Skeleton width={14} height={10} radius={1} index={index + 1} />
          </div>
        ))}
      </div>
    </figure>
  );
}
