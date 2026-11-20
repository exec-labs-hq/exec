import {
  ChevronsRight,
  Magnet,
  Minus,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { Fps } from 'exec-video/model';
import { formatDurationReadout } from '../model/time-format.js';

export interface TransportBarProps {
  readonly playing: boolean;
  readonly frame: number;
  readonly durationF: number;
  readonly fps: Fps;
  readonly muted: boolean;
  readonly snap?: boolean;
  readonly ripple?: boolean;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (delta: number) => void;
  readonly onToggleMute: () => void;
  readonly onToggleSnap?: () => void;
  readonly onToggleRipple?: () => void;
  readonly onZoomStep: (factor: number) => void;
  readonly onClose: () => void;
}

export function TransportBar({
  playing,
  frame,
  durationF,
  fps,
  muted,
  snap = true,
  ripple = false,
  onTogglePlay,
  onStepFrames,
  onToggleMute,
  onToggleSnap,
  onToggleRipple,
  onZoomStep,
  onClose,
}: TransportBarProps) {
  const btnClass =
    'inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';
  const activeToggleClass =
    'inline-flex h-6 w-6 items-center justify-center rounded-sm bg-accent text-primary transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';

  return (
    <div className="flex h-8 shrink-0 items-center justify-between border-b border-border bg-canvas-panel px-2.5 select-none">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="Previous frame"
          onClick={() => onStepFrames(-1)}
          className={btnClass}
        >
          <SkipBack size={13} />
        </button>
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={onTogglePlay}
          className="inline-flex h-6 w-6 items-center justify-center rounded-sm bg-control text-foreground transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
          type="button"
          aria-label="Next frame"
          onClick={() => onStepFrames(1)}
          className={btnClass}
        >
          <SkipForward size={13} />
        </button>
        <button
          type="button"
          aria-label={muted ? 'Unmute preview' : 'Mute preview'}
          aria-pressed={muted}
          onClick={onToggleMute}
          className={btnClass}
        >
          {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        </button>
        <span
          data-testid="timeline-time-readout"
          className="ml-1.5 shrink-0 whitespace-nowrap type-caption text-foreground tabular-nums"
        >
          {formatDurationReadout(frame, durationF, fps)}
        </span>
      </div>

      <div className="flex items-center gap-1">
        {onToggleSnap && (
          <button
            type="button"
            aria-label="Toggle snapping"
            aria-pressed={snap}
            onClick={onToggleSnap}
            className={snap ? activeToggleClass : btnClass}
          >
            <Magnet size={13} />
          </button>
        )}
        {onToggleRipple && (
          <button
            type="button"
            aria-label="Toggle ripple edit"
            aria-pressed={ripple}
            onClick={onToggleRipple}
            className={ripple ? activeToggleClass : btnClass}
          >
            <ChevronsRight size={13} />
          </button>
        )}
        <span className="mx-1 shrink-0 whitespace-nowrap rounded-sm border border-border bg-muted px-1.5 py-0.5 type-micro text-muted-foreground tabular-nums">
          {fps} fps
        </span>
        <button
          type="button"
          aria-label="Zoom timeline out"
          onClick={() => onZoomStep(0.8)}
          className={btnClass}
        >
          <Minus size={13} />
        </button>
        <button
          type="button"
          aria-label="Zoom timeline in"
          onClick={() => onZoomStep(1.25)}
          className={btnClass}
        >
          <Plus size={13} />
        </button>
        <button
          type="button"
          aria-label="Close timeline"
          onClick={onClose}
          className={btnClass}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
