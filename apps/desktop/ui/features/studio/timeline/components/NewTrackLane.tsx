import { useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { NewGlyph } from '../../../../components/icons/index.js';
import type { MenuPosition } from '../../../../components/menu/PopoverMenu.js';
import type { ClipDragPreview } from '../runtime/useClipDrags.js';
import { NEW_TRACK_ID } from '../model/move-to-new-track.js';
import { HEADER_COLUMN_WIDTH, TRACK_ROW_HEIGHT } from '../model/layout.js';
import { frameToPx } from '../model/zoom.js';
import { TrackPicker, type TrackCreation } from './TrackPicker.js';

export interface NewTrackLaneProps {
  readonly contentWidthPx: number;
  readonly pxPerFrame: number;
  readonly dragPreview: ClipDragPreview | null;
  readonly trackCreation?: TrackCreation | undefined;
}

/**
 * The empty lane under the last track. The timeline never runs out of room: a clip dragged here, or a file dropped
 * here, becomes a new track. It lights up while a clip would land on it.
 */
export function NewTrackLane({ contentWidthPx, pxPerFrame, dragPreview, trackCreation }: NewTrackLaneProps) {
  const active = dragPreview?.trackId === NEW_TRACK_ID;
  const trigger = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<MenuPosition | null>(null);
  return (
    <div data-new-track-lane="" data-active={active || undefined} style={{ height: `${TRACK_ROW_HEIGHT}px` }} className="flex min-w-full shrink-0 items-stretch bg-canvas-floor">
      <div style={{ width: `${HEADER_COLUMN_WIDTH}px` }} className="sticky left-0 z-40 flex shrink-0 items-center justify-center border-r border-b border-r-border-strong border-b-border bg-canvas-panel px-2">
        {trackCreation ? <div onClick={(event) => event.stopPropagation()}>
          <Button ref={trigger} label="New track" size="sm" variant="ghost"
            icon={<Icon icon={NewGlyph} size="xsm" color="inherit" />} aria-haspopup="menu" aria-expanded={target !== null}
            onKeyDown={(event) => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); }}
            onClick={(event) => {
              const { left, top } = event.currentTarget.getBoundingClientRect();
              setTarget(target ? null : { x: left, y: top - 6 });
            }}>
            <span className="type-button">New track</span>
          </Button>
          <TrackPicker target={target} trackCreation={trackCreation} trigger={() => trigger.current}
            onDismiss={() => setTarget(null)} placement="above" />
        </div> : <span className="type-caption text-muted-foreground">New track</span>}
      </div>
      <div style={{ width: `${contentWidthPx}px` }} className="relative border-b border-border p-1">
        <div className={`relative h-full rounded-sm border border-dashed ${active ? 'border-primary bg-primary/10' : 'border-border'}`}>
          {active && dragPreview ? (
            <div
              aria-hidden
              style={{ left: `${frameToPx(dragPreview.start, pxPerFrame)}px`, width: `${Math.max(6, frameToPx(dragPreview.dur, pxPerFrame))}px` }}
              className="absolute inset-y-0.5 rounded-sm bg-primary/40"
            />
          ) : (
            <span
              style={{ left: `calc(${HEADER_COLUMN_WIDTH}px + var(--spacing) * 3)` }}
              className="pointer-events-none sticky inline-flex h-full items-center type-caption text-muted-foreground"
            >
              Drop a clip or file here for a new track
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
