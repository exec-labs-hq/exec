import React from 'react';

export interface MemoryListSkeletonProps {
  rows?: number;
  hasIcon?: boolean;
  hasGroupTitle?: boolean;
}

export function MemoryListSkeleton({
  rows = 4,
  hasIcon = true,
  hasGroupTitle = true,
}: MemoryListSkeletonProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2 w-full animate-pulse" role="status" aria-label="Loading content">
      <span className="sr-only">Loading content...</span>
      {hasGroupTitle && (
        <div className="flex items-center justify-between px-1 pb-1">
          <div className="h-3.5 w-28 rounded-compact-control bg-muted/60" />
          <div className="h-3 w-12 rounded-compact-control bg-muted/40" />
        </div>
      )}
      <div className="overflow-hidden rounded-sm border border-border/60 bg-card/40 shadow-panel divide-y divide-border/40">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center justify-between gap-3.5 p-4">
            <div className="flex min-w-0 items-center gap-3.5 flex-1">
              {hasIcon && (
                <div className="size-9 shrink-0 rounded-sm bg-muted/50 border border-border/40" />
              )}
              <div className="min-w-0 flex-1">
                <div
                  className="h-3.5 rounded-compact-control bg-muted/70"
                  style={{ width: `${Math.min(75, 40 + (i % 3) * 15)}%` }}
                />
                <div
                  className="mt-2 h-2.5 rounded-compact-control bg-muted/40"
                  style={{ width: `${Math.min(90, 55 + (i % 2) * 20)}%` }}
                />
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2.5">
              <div className="hidden sm:block h-3 w-14 rounded-compact-control bg-muted/40" />
              <div className="h-5 w-16 rounded-sm bg-muted/50 border border-border/40" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MemoryDetailSkeleton(): React.JSX.Element {
  return (
    <div className="flex flex-col gap-6 w-full animate-pulse" role="status" aria-label="Loading session details">
      <span className="sr-only">Loading details...</span>
      {/* Back button */}
      <div className="h-4 w-20 rounded-compact-control bg-muted/50" />

      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="size-10 shrink-0 rounded-sm bg-muted/50 border border-border/40" />
          <div>
            <div className="h-6 w-56 rounded-compact-control bg-muted/70" />
            <div className="mt-2 h-3 w-36 rounded-compact-control bg-muted/40" />
          </div>
        </div>
        <div className="h-8 w-28 rounded-sm bg-muted/50 border border-border/40" />
      </div>

      {/* Group 1 */}
      <div className="flex flex-col gap-2">
        <div className="h-3.5 w-24 rounded-compact-control bg-muted/60 px-1" />
        <div className="overflow-hidden rounded-sm border border-border/60 bg-card/40 p-3.5 shadow-panel flex items-center justify-between">
          <div className="flex flex-col gap-1.5 flex-1">
            <div className="h-3.5 w-32 rounded-compact-control bg-muted/60" />
            <div className="h-3 w-48 rounded-compact-control bg-muted/40" />
          </div>
          <div className="h-5 w-20 rounded-sm bg-muted/50 border border-border/40" />
        </div>
      </div>

      {/* Group 2 (Events) */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between px-1">
          <div className="h-3.5 w-28 rounded-compact-control bg-muted/60" />
          <div className="h-6 w-20 rounded-sm bg-muted/50" />
        </div>
        <div className="overflow-hidden rounded-sm border border-border/60 bg-card/40 shadow-panel divide-y divide-border/40">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center justify-between gap-3 p-3">
              <div className="flex items-center gap-2.5 flex-1 min-w-0">
                <div className="size-3.5 rounded-compact-control bg-muted/40 shrink-0" />
                <div className="h-3 w-12 rounded-compact-control bg-muted/40 shrink-0" />
                <div className="h-4 w-16 rounded-sm bg-muted/60 border border-border/40 shrink-0" />
                <div
                  className="h-3 rounded-compact-control bg-muted/50 flex-1 max-w-md"
                  style={{ width: `${50 + (i % 3) * 15}%` }}
                />
              </div>
              <div className="h-6 w-14 rounded-sm bg-muted/40 shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
