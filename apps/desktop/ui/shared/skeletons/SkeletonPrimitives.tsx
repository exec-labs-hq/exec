/**
 * Global Skeleton Architecture - Apple Inset & Surface Primitives
 *
 * Implements geometry-stable, zero-layout-shift loading placeholders across Exec.
 *
 * Core Invariants:
 * 1. Exact Geometry: Matches the real component's width, height, padding, and borders
 *    so nothing moves or snaps when live data lands.
 * 2. Motion Safe: Uses staggered wave indices (`index={i}`) with `motion-safe:animate-pulse`,
 *    settling to a calm static shape under reduced motion preferences.
 * 3. Accessible: Every visual silhouette is `aria-hidden="true"` behind one clear,
 *    screen-reader-polite status announcement (`role="status"`).
 */

import React from 'react';
import { Skeleton, type SkeletonRadius } from '@astryxdesign/core/Skeleton';

// ============================================================================
// ATOMIC SKELETON PRIMITIVES
// ============================================================================

export interface SkeletonLineProps {
  width?: number | string;
  height?: number | string;
  radius?: SkeletonRadius;
  index?: number;
  className?: string;
}

export function SkeletonLine({
  width = '100%',
  height = 12,
  radius = 1,
  index = 0,
  className = '',
}: SkeletonLineProps): React.JSX.Element {
  return (
    <div className={className} style={{ width }}>
      <Skeleton width="100%" height={height} radius={radius} index={index} />
    </div>
  );
}

export interface SkeletonCircleProps {
  size: number;
  index?: number;
  className?: string;
}

export function SkeletonCircle({
  size,
  index = 0,
  className = '',
}: SkeletonCircleProps): React.JSX.Element {
  return (
    <div className={`shrink-0 ${className}`} style={{ width: size, height: size }}>
      <Skeleton width={size} height={size} radius="rounded" index={index} />
    </div>
  );
}

export interface SkeletonParagraphProps {
  lines?: number;
  widths?: (number | string)[];
  gap?: string;
  indexOffset?: number;
  className?: string;
}

export function SkeletonParagraph({
  lines = 3,
  widths = ['100%', '85%', '60%'],
  gap = 'gap-2',
  indexOffset = 0,
  className = '',
}: SkeletonParagraphProps): React.JSX.Element {
  return (
    <div className={`flex flex-col ${gap} ${className}`}>
      {Array.from({ length: lines }).map((_, i) => {
        const w = widths[i % widths.length] ?? '100%';
        return (
          <SkeletonLine
            key={i}
            width={w}
            height={11}
            radius={1}
            index={indexOffset + i}
          />
        );
      })}
    </div>
  );
}

// ============================================================================
// DOMAIN: CADENCE / PLANS KANBAN BOARD SKELETON
// ============================================================================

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
            {/* Lane Header */}
            <div className="flex items-center justify-between px-1 py-1">
              <div className="flex items-center gap-2">
                <SkeletonCircle size={14} index={laneIdx} />
                <SkeletonLine width={80} height={13} radius={1} index={laneIdx + 1} />
              </div>
              <SkeletonLine width={22} height={16} radius="rounded" index={laneIdx + 2} />
            </div>

            {/* Lane Cards */}
            <div className="flex flex-col gap-2.5">
              {Array.from({ length: lane.count }).map((_, cardIdx) => {
                const baseIdx = laneIdx * 4 + cardIdx * 2;
                return (
                  <div
                    key={cardIdx}
                    className="flex flex-col gap-2.5 rounded-card border border-border bg-card/60 p-3.5 shadow-inset-hairline"
                  >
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

// ============================================================================
// DOMAIN: CADENCE / PLANS LIST SKELETON
// ============================================================================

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
              <div className="mt-1.5">
                <SkeletonLine width={i % 2 === 0 ? '25%' : '35%'} height={11} radius={1} index={i + 2} />
              </div>
            </div>
            <SkeletonLine width={70} height={20} radius="rounded" index={i + 3} />
            <SkeletonLine width={50} height={12} radius={1} index={i + 4} />
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// DOMAIN: PLAN CHECKLIST SKELETON
// ============================================================================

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

// ============================================================================
// DOMAIN: LOOPS GRID SKELETON
// ============================================================================

export function LoopsGridSkeleton(): React.JSX.Element {
  return (
    <div className="w-full px-6 py-4" role="status">
      <p className="sr-only">Loading Loops</p>
      <div
        aria-hidden="true"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            className="flex flex-col gap-3 rounded-card border border-border bg-card/60 p-4 shadow-inset-hairline"
          >
            {/* Top row: schedule pill and status */}
            <div className="flex items-center justify-between">
              <SkeletonLine width={75} height={18} radius="rounded" index={i * 3} />
              <SkeletonCircle size={8} index={i * 3 + 1} />
            </div>

            {/* Middle: Title and prompt summary */}
            <div className="flex flex-col gap-2">
              <SkeletonLine width={i % 2 === 0 ? '70%' : '85%'} height={15} radius={1} index={i * 3 + 2} />
              <SkeletonLine width="95%" height={11} radius={1} index={i * 3 + 3} />
              <SkeletonLine width="60%" height={11} radius={1} index={i * 3 + 4} />
            </div>

            {/* Bottom: repo badge and last run time */}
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

// ============================================================================
// DOMAIN: AGENT SESSIONS SKELETON
// ============================================================================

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
              <div className="mt-1">
                <SkeletonLine width={i % 2 === 0 ? '80%' : '65%'} height={11} radius={1} index={i * 2 + 2} />
              </div>
            </div>
            <SkeletonLine width={35} height={11} radius={1} index={i * 2 + 3} />
          </div>
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// DOMAIN: CONVERSATION TRANSCRIPT SKELETON
// ============================================================================

export function ThreadTranscriptSkeleton({ className = '' }: { className?: string } = {}): React.JSX.Element {
  return (
    <div className={`flex min-w-0 flex-col gap-3 py-3 ${className}`} role="status">
      <p className="sr-only">Loading conversation</p>
      <div aria-hidden="true" className="flex min-w-0 flex-col gap-4">
        {/* User prompt message bubble (aligned right, matching conversation card geometry) */}
        <div className="flex flex-col gap-1.5">
          <div className="ml-auto w-full max-w-[480px] rounded-card border border-border bg-card/60 px-3 py-2.5 shadow-inset-hairline">
            <SkeletonLine width="85%" height={13} radius={1} index={0} />
            <div className="mt-2">
              <SkeletonLine width="55%" height={13} radius={1} index={1} />
            </div>
          </div>
        </div>

        {/* Assistant reply message (aligned left, matching markdown transcript prose) */}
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

// ============================================================================
// DOMAIN: PICKER MENU / DROPDOWN SKELETON
// ============================================================================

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

// ============================================================================
// DOMAIN: SETTINGS GROUP SKELETON
// ============================================================================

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
              <div className="mt-1">
                <SkeletonLine width={i === 0 ? '60%' : '45%'} height={11} radius={1} index={i * 3 + 2} />
              </div>
            </div>
          </div>
          <SkeletonLine width={64} height={24} radius="rounded" index={i * 3 + 3} />
        </div>
      ))}
    </>
  );
}

// ============================================================================
// DOMAIN: MEMORY LIST SKELETON
// ============================================================================

export function MemoryListSkeleton({ count = 4 }: { count?: number }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2" role="status">
      <p className="sr-only">Searching local memory</p>
      <div aria-hidden="true" className="flex flex-col gap-2">
        {Array.from({ length: count }).map((_, i) => (
          <div
            key={i}
            className="flex flex-col gap-2 rounded-card border border-border bg-card/60 p-3 shadow-inset-hairline"
          >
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

// ============================================================================
// DOMAIN: NOTIFICATIONS LIST SKELETON
// ============================================================================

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
      <div
        aria-hidden="true"
        className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border"
      >
        {Array.from({ length: count }).map((_, i) => (
          <div
            key={i}
            className={`flex items-start gap-3 px-3.5 ${dense ? 'py-2' : 'py-2.5'}`}
          >
            <span className="mt-[7px] flex h-1.5 w-1.5 shrink-0 items-center">
              <SkeletonCircle size={6} index={i * 3} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <SkeletonLine
                  width={i % 2 === 0 ? '55%' : '70%'}
                  height={13}
                  radius={1}
                  index={i * 3 + 1}
                />
                <SkeletonLine width={45} height={10} radius={1} index={i * 3 + 2} />
              </div>
              <div className="mt-1">
                <SkeletonLine
                  width={i % 2 === 0 ? '40%' : '30%'}
                  height={11}
                  radius={1}
                  index={i * 3 + 3}
                />
              </div>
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

