import {
  ChevronsRight,
  ExternalLink,
  Magnet,
  Minus,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { Fps, TimelineSettings, TimelineVerifyFinding } from 'exec-video/model';
import { formatDurationReadout } from '../model/time-format.js';
import type { TimelineUiMode } from '../model/timeline-state.js';
import { VerifyStatusBadge } from './VerifyStatusBadge.js';

export interface TransportBarProps {
  readonly playing: boolean;
  readonly frame: number;
  readonly durationF: number;
  readonly fps: Fps;
  readonly settings?: TimelineSettings | undefined;
  readonly muted: boolean;
  readonly snap?: boolean;
  readonly ripple?: boolean;
  readonly mode?: TimelineUiMode;
  readonly clipCount?: number;
  readonly verifyFindings?: readonly TimelineVerifyFinding[];
  readonly motionOpen?: boolean;
  readonly inspectorOpen?: boolean;
  readonly canPopOutPlayer?: boolean;
  readonly playerPoppedOut?: boolean;
  readonly exportSlot?: ReactNode;
  readonly onTogglePlay: () => void;
  readonly onStepFrames: (delta: number) => void;
  readonly onToggleMute: () => void;
  readonly onToggleSnap?: () => void;
  readonly onToggleRipple?: () => void;
  readonly onModeChange?: (mode: TimelineUiMode) => void;
  readonly onToggleMotion?: () => void;
  readonly onToggleInspector?: () => void;
  readonly onPopOutPlayer?: () => void;
  readonly onReturnPlayer?: () => void;
  readonly onZoomStep: (factor: number) => void;
  readonly onClose: () => void;
}

export function TransportBar({
  playing, frame, durationF, fps, settings, muted, snap = true, ripple = false,
  mode = 'dock', clipCount = 0, verifyFindings = [], motionOpen = false, inspectorOpen = false,
  canPopOutPlayer = false, playerPoppedOut = false, exportSlot,
  onTogglePlay, onStepFrames, onToggleMute, onToggleSnap, onToggleRipple,
  onModeChange, onToggleMotion, onToggleInspector, onPopOutPlayer, onReturnPlayer, onZoomStep, onClose,
}: TransportBarProps) {
  const btnClass =
    'inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';
  const activeToggleClass =
    'inline-flex h-6 w-6 items-center justify-center rounded-sm bg-accent text-primary transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';

  return (
    <div className="flex h-8 shrink-0 items-center justify-between border-b border-border bg-canvas-panel px-2.5 select-none">
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Previous frame" onClick={() => onStepFrames(-1)} className={btnClass}>
          <SkipBack size={13} />
        </button>
        <button
          type="button" aria-label={playing ? 'Pause' : 'Play'} onClick={onTogglePlay}
          className="inline-flex h-6 w-6 items-center justify-center rounded-sm bg-control text-foreground transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button type="button" aria-label="Next frame" onClick={() => onStepFrames(1)} className={btnClass}>
          <SkipForward size={13} />
        </button>
        <button
          type="button" aria-label={muted ? 'Unmute preview' : 'Mute preview'} aria-pressed={muted}
          onClick={onToggleMute} className={btnClass}
        >
          {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
        </button>
        <span data-testid="timeline-time-readout" className="ml-1 shrink-0 whitespace-nowrap type-caption text-foreground tabular-nums">
          {formatDurationReadout(frame, durationF, fps)}
        </span>
        <VerifyStatusBadge clipCount={clipCount} findings={verifyFindings} />
        {onToggleMotion && (
          <button
            type="button"
            aria-label="Motion blocks"
            aria-expanded={motionOpen}
            aria-pressed={motionOpen}
            onClick={onToggleMotion}
            className={`ml-1 inline-flex h-6 items-center gap-1 rounded-sm border border-border px-2 type-micro transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none ${
              motionOpen ? 'bg-accent font-medium text-primary' : 'bg-control text-foreground hover:bg-accent'
            }`}
          >
            <Sparkles size={11} />
            <span>Motion</span>
          </button>
        )}
      </div>

      {onModeChange && (
        <div role="radiogroup" aria-label="Workspace view" className="inline-flex items-center rounded-sm border border-border bg-muted p-0.5 type-micro">
          <button
            type="button" role="radio" aria-label="Canvas view" aria-checked={mode === 'dock'}
            onClick={() => onModeChange('dock')}
            className={`rounded-compact-control px-2 py-0.5 transition-colors duration-(--duration-fast) ${
              mode === 'dock' ? 'bg-control font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Canvas
          </button>
          <button
            type="button" role="radio" aria-label="Video view" aria-checked={mode === 'expanded'}
            onClick={() => onModeChange('expanded')}
            className={`rounded-compact-control px-2 py-0.5 transition-colors duration-(--duration-fast) ${
              mode === 'expanded' ? 'bg-control font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Video
          </button>
        </div>
      )}

      <div className="flex items-center gap-1">
        {onToggleSnap && (
          <button type="button" aria-label="Toggle snapping" aria-pressed={snap} onClick={onToggleSnap} className={snap ? activeToggleClass : btnClass}>
            <Magnet size={13} />
          </button>
        )}
        {onToggleRipple && (
          <button type="button" aria-label="Toggle ripple edit" aria-pressed={ripple} onClick={onToggleRipple} className={ripple ? activeToggleClass : btnClass}>
            <ChevronsRight size={13} />
          </button>
        )}
        <span className="mx-0.5 shrink-0 whitespace-nowrap rounded-sm border border-border bg-muted px-1.5 py-0.5 type-micro text-muted-foreground tabular-nums">
          {settings ? `${settings.width}x${settings.height} · ${fps} fps` : `${fps} fps`}
        </span>
        {canPopOutPlayer && (
          <button
            type="button"
            aria-label={playerPoppedOut ? 'Return player to dock' : 'Pop out player'}
            aria-pressed={playerPoppedOut}
            onClick={() => (playerPoppedOut ? onReturnPlayer?.() : onPopOutPlayer?.())}
            className={playerPoppedOut ? activeToggleClass : btnClass}
          >
            <ExternalLink size={13} />
          </button>
        )}
        {mode === 'dock' && onToggleInspector && (
          <button
            type="button" aria-label="Toggle timeline inspector" aria-pressed={inspectorOpen}
            onClick={onToggleInspector} className={inspectorOpen ? activeToggleClass : btnClass}
          >
            <SlidersHorizontal size={13} />
          </button>
        )}
        <button type="button" aria-label="Zoom timeline out" onClick={() => onZoomStep(0.8)} className={btnClass}>
          <Minus size={13} />
        </button>
        <button type="button" aria-label="Zoom timeline in" onClick={() => onZoomStep(1.25)} className={btnClass}>
          <Plus size={13} />
        </button>
        {exportSlot}
        <button type="button" aria-label="Close timeline" onClick={onClose} className={btnClass}>
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
