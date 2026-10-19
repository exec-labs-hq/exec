import { Skeleton } from '@astryxdesign/core/Skeleton';
import { SettingsGroup } from '../../settings/public.js';

export function LibraryItemRowSkeleton({ index = 0 }: { index?: number }): React.JSX.Element {
  return (
    <div className="flex w-full items-center justify-between gap-4 border-b border-border px-3.5 py-3 last:border-b-0">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-border/50 bg-muted/50">
          <Skeleton width={16} height={16} radius={1} index={index} />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton width={`${52 + (index % 3) * 14}%`} height={13} radius={1} index={index + 1} />
          <Skeleton width={`${36 + (index % 2) * 18}%`} height={10} radius={1} index={index + 2} />
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Skeleton width={84} height={20} radius="rounded" index={index + 3} />
        <Skeleton width={52} height={20} radius="rounded" index={index + 4} />
        <Skeleton width={40} height={11} radius={1} index={index + 5} />
      </div>
    </div>
  );
}

export function LibraryOverviewSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading Library overview" className="flex flex-col gap-6 [&>section]:mt-0">
      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, idx) => (
          <div
            key={idx}
            className="flex min-h-[112px] flex-col justify-between gap-3 rounded-card border border-border bg-card/60 p-4 shadow-inset-hairline"
          >
            <div className="flex items-center justify-between gap-2">
              <Skeleton width={64} height={11} radius={1} index={idx} />
              <Skeleton width={14} height={14} radius={1} index={idx + 1} />
            </div>
            <Skeleton width={44} height={24} radius={1} index={idx + 2} />
            <div className="flex items-center gap-1.5">
              <Skeleton width={76} height={20} radius="rounded" index={idx + 3} />
              {idx > 0 && <Skeleton width={58} height={20} radius="rounded" index={idx + 4} />}
            </div>
          </div>
        ))}
      </div>

      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-3 px-1">
          <Skeleton width={56} height={11} radius={1} index={1} />
          <Skeleton width={20} height={11} radius={1} index={2} />
        </div>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, idx) => (
            <div
              key={idx}
              className="flex min-h-[108px] flex-col justify-between gap-3.5 rounded-card border border-border bg-card/60 p-4 shadow-inset-hairline"
            >
              <div className="flex w-full items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/60">
                    <Skeleton width={16} height={16} radius={1} index={idx} />
                  </div>
                  <Skeleton width={`${44 + (idx % 2) * 18}%`} height={12} radius={1} index={idx + 1} />
                </div>
                <Skeleton width={46} height={11} radius={1} index={idx + 2} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton width={64} height={20} radius="rounded" index={idx + 3} />
                <Skeleton width={80} height={20} radius="rounded" index={idx + 4} />
                <Skeleton width={74} height={20} radius="rounded" index={idx + 5} />
              </div>
            </div>
          ))}
        </div>
      </section>

      <SettingsGroup title="Recently updated">
        {Array.from({ length: 5 }, (_, idx) => (
          <LibraryItemRowSkeleton key={idx} index={idx} />
        ))}
      </SettingsGroup>
    </div>
  );
}

export function LibraryFileTreeSkeletonRows({ count = 6 }: { count?: number }): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading more files" className="space-y-1 py-1 pl-3">
      {Array.from({ length: count }, (_, idx) => (
        <div key={idx} className="flex items-center gap-2 rounded-sm px-2 py-1.5">
          <Skeleton width={14} height={14} radius={1} index={idx} />
          <Skeleton width={`${54 + (idx % 3) * 14}%`} height={12} radius={1} index={idx + 1} />
        </div>
      ))}
    </div>
  );
}

export function LibraryDocumentBodySkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading document preview" className="space-y-6">
      <div className="space-y-3">
        <Skeleton width="46%" height={24} radius={1} index={0} />
        <Skeleton width="92%" height={13} radius={1} index={1} />
        <Skeleton width="84%" height={13} radius={1} index={2} />
        <Skeleton width="68%" height={13} radius={1} index={3} />
      </div>
      <div className="space-y-3">
        <Skeleton width="32%" height={18} radius={1} index={4} />
        <div className="rounded-sm border border-border bg-background/40 p-4 space-y-2.5">
          <Skeleton width="78%" height={12} radius={1} index={5} />
          <Skeleton width="64%" height={12} radius={1} index={6} />
          <Skeleton width="82%" height={12} radius={1} index={7} />
        </div>
      </div>
      <div className="space-y-2.5">
        <Skeleton width="28%" height={18} radius={1} index={8} />
        <Skeleton width="88%" height={13} radius={1} index={9} />
        <Skeleton width="76%" height={13} radius={1} index={10} />
        <Skeleton width="60%" height={13} radius={1} index={11} />
      </div>
    </div>
  );
}

export function LibraryFilesSkeleton(): React.JSX.Element {
  return (
    <div
      role="status"
      aria-label="Loading Library files"
      className="flex h-full min-h-0 flex-1 overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline"
    >
      <aside className="flex h-full min-h-0 w-64 shrink-0 flex-col border-r border-border bg-background/30 p-3 space-y-3">
        <div className="flex items-center justify-between px-1">
          <Skeleton width="62%" height={14} radius={1} index={0} />
          <Skeleton width={18} height={12} radius={1} index={1} />
        </div>
        <LibraryFileTreeSkeletonRows count={8} />
      </aside>
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card/80 px-5 py-3">
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton width={160} height={12} radius={1} index={0} />
            <Skeleton width={220} height={11} radius={1} index={1} />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Skeleton width={88} height={22} radius="rounded" index={2} />
            <Skeleton width={54} height={22} radius="rounded" index={3} />
            <Skeleton width={128} height={28} radius={1} index={4} />
          </div>
        </header>
        <div className="flex-1 min-h-0 overflow-y-auto p-6">
          <LibraryDocumentBodySkeleton />
        </div>
      </div>
    </div>
  );
}

export function LibraryGroupListSkeleton(): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading Library items" className="flex flex-col gap-5">
      {Array.from({ length: 2 }, (_, groupIdx) => (
        <section key={groupIdx} className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3 px-1 py-1.5">
            <div className="flex items-center gap-2">
              <Skeleton width={16} height={16} radius={1} index={groupIdx} />
              <Skeleton width={132} height={14} radius={1} index={groupIdx + 1} />
            </div>
            <Skeleton width={24} height={18} radius="rounded" index={groupIdx + 2} />
          </div>
          <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
            {Array.from({ length: 3 }, (_, rowIdx) => (
              <LibraryItemRowSkeleton key={rowIdx} index={groupIdx * 3 + rowIdx} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
