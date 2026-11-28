import type { ReactNode } from 'react';
import type { TimelineVerifyFinding } from 'exec-video/model';
import { IconAction } from '../../../../components/IconAction.js';
import { CollapseGlyph, ExpandGlyph } from '../../../../components/icons/index.js';
import { placementForMode } from '../model/popover-placement.js';
import { formatDurationReadout } from '../model/time-format.js';
import type { TimelineUiMode } from '../model/timeline-state.js';
import { AddMenu, type AddMenuProps } from './AddMenu.js';
import { PlaybackControls } from './PlaybackControls.js';
import { TimelineOptionsMenu, type TimelineOptionsMenuProps } from './TimelineOptionsMenu.js';
import { VerifyStatusBadge } from './VerifyStatusBadge.js';
import { ZoomControl } from './ZoomControl.js';

export interface TransportBarProps extends Omit<TimelineOptionsMenuProps, 'placement' | 'zoomInMenu'> {
  readonly playing: boolean;
  readonly frame: number;
  readonly durationF: number;
  readonly mode: TimelineUiMode;
  readonly compact: boolean;
  /** Whether the dock is wide enough to keep zoom on the bar. */
  readonly zoomOnBar: boolean;
  readonly clipCount: number;
  readonly verifyFindings: readonly TimelineVerifyFinding[];
  readonly pxPerFrame: number;
  readonly exportSlot?: ReactNode;
  readonly motionOpen: boolean;
  readonly onAddScene?: (() => void) | undefined;
  readonly onAddScene3D?: (() => void) | undefined;
  readonly onToggleMotion?: (() => void) | undefined;
  readonly onGenerateAudio?: ((kind: 'music' | 'voice') => void) | undefined;
  readonly onImportMedia?: (() => void) | undefined;
  readonly trackCreation?: AddMenuProps['trackCreation'];
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (delta: number) => void;
  readonly onZoomSet: (pxPerFrame: number) => void;
  readonly onZoomFit: () => void;
  /** Absent where the layout is fixed, which also removes the expand and collapse control. */
  readonly onModeChange?: ((mode: TimelineUiMode) => void) | undefined;
}

/**
 * Three zones: adding and where you are (Add, time and check status), playback in the centre, and the view on the right
 * (zoom, export, size, options, close). Below `ZOOM_BAR_DOCK_WIDTH` zoom moves into the options menu so the bar never crowds.
 * The bar is the positioned ancestor of every popover it opens, so they align to the dock edge at any width.
 */
export function TransportBar({
  playing, frame, durationF, mode, compact, zoomOnBar, clipCount, verifyFindings, pxPerFrame, exportSlot,
  motionOpen, onAddScene, onAddScene3D, onToggleMotion, onGenerateAudio, onImportMedia, trackCreation, onTogglePlay, onStepFrames, onZoomSet, onZoomFit, onModeChange, ...menu
}: TransportBarProps) {
  const placement = placementForMode(mode);
  const expanded = mode === 'expanded';
  const modeLabel = expanded ? 'Collapse timeline' : 'Expand timeline';
  return (
    <div className="relative grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border bg-canvas-panel px-3 select-none">
      <div className="flex min-w-0 items-center gap-2">
        <AddMenu placement={placement} compact={compact} motionOpen={motionOpen} onAddScene={onAddScene} onAddScene3D={onAddScene3D} onToggleMotion={onToggleMotion} onGenerateAudio={onGenerateAudio} onImportMedia={onImportMedia} trackCreation={trackCreation} />
        <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
        <span data-testid="timeline-time-readout" className="min-w-0 truncate type-caption text-foreground tabular-nums">
          {formatDurationReadout(frame, durationF, menu.fps)}
        </span>
        <VerifyStatusBadge clipCount={clipCount} findings={verifyFindings} compact={compact} placement={placement} />
      </div>
      <PlaybackControls playing={playing} onTogglePlay={onTogglePlay} onStepFrames={onStepFrames} />
      <div className="flex min-w-0 items-center justify-end gap-1">
        {zoomOnBar && (
          <>
            <ZoomControl pxPerFrame={pxPerFrame} onZoomSet={onZoomSet} onZoomStep={menu.onZoomStep} onZoomFit={onZoomFit} />
            <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
          </>
        )}
        {exportSlot}
        {onModeChange && (
          <IconAction
            size="compact"
            label={modeLabel}
            tooltip={expanded ? 'Collapse (Shift+T)' : 'Expand (Shift+T)'}
            icon={expanded ? CollapseGlyph : ExpandGlyph}
            onClick={() => onModeChange(expanded ? 'dock' : 'expanded')}
          />
        )}
        <TimelineOptionsMenu placement={placement} zoomInMenu={!zoomOnBar} {...menu} />
      </div>
    </div>
  );
}
