import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import type { Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { planTimelineDropInsert, type TimelineDropInsertionLineState } from '../model/drop-insert.js';
import { HEADER_COLUMN_WIDTH, TIMELINE_ASSET_MIME } from '../model/layout.js';
import type { VisibleFrameRange } from '../model/visible-range.js';

export interface ExternalTimelineHover {
  readonly items: readonly TimelineAssetItem[];
  readonly clientX: number;
  readonly clientY: number;
}

export interface UseTimelineDropTargetOptions {
  readonly timeline: Timeline;
  readonly pxPerFrame: number;
  readonly scrollX: number;
  readonly trackHeights: Readonly<Record<string, number>>;
  readonly snap: boolean;
  readonly playheadFrame: number;
  readonly visibleRange: VisibleFrameRange;
  readonly externalHover?: ExternalTimelineHover | null;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

function parseAssetTransfer(dt: DataTransfer | null | undefined): TimelineAssetItem[] {
  if (!dt) return [];
  const raw = dt.getData(TIMELINE_ASSET_MIME);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { items?: unknown };
    if (!Array.isArray(parsed?.items)) return [];
    return parsed.items.filter(
      (item): item is TimelineAssetItem =>
        Boolean(item && typeof item === 'object' && typeof (item as TimelineAssetItem).hash === 'string' && typeof (item as TimelineAssetItem).ext === 'string'),
    );
  } catch {
    return [];
  }
}

export function useTimelineDropTarget(options: UseTimelineDropTargetOptions) {
  const [insertionLine, setInsertionLine] = useState<TimelineDropInsertionLineState | null>(null);
  const scrollerElRef = useRef<HTMLElement | null>(null);
  const cachedDragItemsRef = useRef<TimelineAssetItem[]>([]);
  const latest = useRef(options);
  latest.current = options;

  const computePlan = useCallback((el: HTMLElement, items: readonly TimelineAssetItem[], clientX: number, clientY: number) => {
    const cur = latest.current;
    const rect = el.getBoundingClientRect();
    const trackAreaX = clientX - rect.left + el.scrollLeft - HEADER_COLUMN_WIDTH;
    const trackAreaY = clientY - rect.top + el.scrollTop;
    return planTimelineDropInsert({
      timeline: cur.timeline,
      items,
      trackAreaX,
      trackAreaY,
      pxPerFrame: cur.pxPerFrame,
      trackHeights: cur.trackHeights,
      snap: cur.snap,
      playheadFrame: cur.playheadFrame,
      visibleRange: cur.visibleRange,
    });
  }, []);

  useEffect(() => {
    const ext = options.externalHover;
    const el = scrollerElRef.current;
    if (!ext || !el || ext.items.length === 0) {
      setInsertionLine((prev) => (prev && cachedDragItemsRef.current.length === 0 ? null : prev));
      return;
    }
    const plan = computePlan(el, ext.items, ext.clientX, ext.clientY);
    setInsertionLine(plan?.indicator ?? null);
  }, [options.externalHover, computePlan]);

  const bindScroller = useCallback((el: HTMLElement | null) => {
    scrollerElRef.current = el;
  }, []);

  const handleDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
    const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : [];
    if (!types.includes(TIMELINE_ASSET_MIME)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    const items = parseAssetTransfer(event.dataTransfer);
    if (items.length > 0) cachedDragItemsRef.current = items;
    const effective = items.length > 0 ? items : cachedDragItemsRef.current;
    if (effective.length === 0) return;
    const plan = computePlan(event.currentTarget, effective, event.clientX, event.clientY);
    setInsertionLine(plan?.indicator ?? null);
  }, [computePlan]);

  const handleDragLeave = useCallback((event: ReactDragEvent<HTMLElement>) => {
    const rel = event.relatedTarget as Node | null;
    if (rel && event.currentTarget.contains(rel)) return;
    setInsertionLine(null);
  }, []);

  const handleDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    const items = parseAssetTransfer(event.dataTransfer);
    const effective = items.length > 0 ? items : cachedDragItemsRef.current;
    cachedDragItemsRef.current = [];
    setInsertionLine(null);
    if (effective.length === 0) return;
    event.preventDefault();
    const plan = computePlan(event.currentTarget, effective, event.clientX, event.clientY);
    if (plan && plan.ops.length > 0) latest.current.onDispatchOps(plan.ops);
  }, [computePlan]);

  return { insertionLine, bindScroller, handleDragOver, handleDragLeave, handleDrop, computePlan };
}
