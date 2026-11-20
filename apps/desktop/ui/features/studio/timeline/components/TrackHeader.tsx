import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react';
import {
  AudioLines,
  Captions,
  Film,
  Layers,
  Lock,
  Mic,
  Music,
  Sparkles,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Track, TrackKind } from 'exec-video/model';
import { HEADER_COLUMN_WIDTH } from '../model/layout.js';
import { TrackAudioMenu, type TrackAudioAction } from './TrackAudioMenu.js';

export type { TrackAudioAction } from './TrackAudioMenu.js';

export interface TrackHeaderProps {
  readonly track: Track;
  readonly selected?: boolean | undefined;
  readonly onSelectTrack?: ((trackId: string) => void) | undefined;
  readonly onToggleMute?: ((track: Track) => void) | undefined;
  readonly onToggleLock?: ((track: Track) => void) | undefined;
  readonly onToggleDuck?: ((track: Track) => void) | undefined;
  readonly onGainCommit?: ((trackId: string, gainDb: number) => void) | undefined;
  readonly onTrackAudioAction?: ((track: Track, action: TrackAudioAction) => void) | undefined;
}

function TrackIcon({ kind }: { readonly kind: TrackKind }) {
  switch (kind) {
    case 'video': return <Film size={11} className="shrink-0 text-muted-foreground" />;
    case 'overlay': return <Layers size={11} className="shrink-0 text-muted-foreground" />;
    case 'motion': return <Sparkles size={11} className="shrink-0 text-muted-foreground" />;
    case 'music': return <Music size={11} className="shrink-0 text-muted-foreground" />;
    case 'voice': return <Mic size={11} className="shrink-0 text-muted-foreground" />;
    case 'sfx': return <Volume2 size={11} className="shrink-0 text-muted-foreground" />;
    case 'caption': return <Captions size={11} className="shrink-0 text-muted-foreground" />;
  }
}

const SUPPORTS_GAIN = new Set<TrackKind>(['video', 'music', 'voice', 'sfx']);
const AUDIO_TRACK_KINDS = new Set<TrackKind>(['music', 'voice', 'sfx']);
const MIN_DB = -60;
const MAX_DB = 12;

export function TrackHeader({
  track, selected = false, onSelectTrack, onToggleMute, onToggleLock,
  onToggleDuck, onGainCommit, onTrackAudioAction,
}: TrackHeaderProps) {
  const iconBtn =
    'inline-flex h-4 w-4 items-center justify-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';
  const pct = Math.max(0, Math.min(100, Math.round(((track.gainDb - MIN_DB) / (MAX_DB - MIN_DB)) * 100)));
  const canAddAudio = AUDIO_TRACK_KINDS.has(track.kind) && !track.locked && Boolean(onTrackAudioAction);

  const handleGainClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (!onGainCommit) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    onGainCommit(track.id, Math.round(MIN_DB + ratio * (MAX_DB - MIN_DB)));
  };

  const handleGainKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!onGainCommit || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    event.stopPropagation();
    onGainCommit(track.id, Math.max(MIN_DB, Math.min(MAX_DB, track.gainDb + (event.key === 'ArrowRight' ? 1 : -1))));
  };

  return (
    <div
      style={{ width: `${HEADER_COLUMN_WIDTH}px` }}
      onClick={(ev) => { ev.stopPropagation(); onSelectTrack?.(track.id); }}
      className={`relative flex h-full shrink-0 flex-col justify-center gap-1 border-r border-border px-2 type-micro text-foreground select-none ${
        selected ? 'bg-accent' : 'bg-canvas-panel'
      }`}
    >
      <div className="flex min-w-0 items-center justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <TrackIcon kind={track.kind} />
          <span className="truncate font-medium leading-none">{track.name}</span>
        </div>
        {canAddAudio && onTrackAudioAction && (
          <TrackAudioMenu track={track} iconBtnClass={iconBtn} onAction={onTrackAudioAction} />
        )}
      </div>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
          aria-pressed={track.muted}
          onClick={(ev) => { ev.stopPropagation(); onToggleMute?.(track); }}
          className={track.muted ? `${iconBtn} text-act` : iconBtn}
        >
          {track.muted ? <VolumeX size={10} /> : <Volume2 size={10} />}
        </button>
        <button
          type="button"
          aria-label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
          aria-pressed={track.locked}
          onClick={(ev) => { ev.stopPropagation(); onToggleLock?.(track); }}
          className={track.locked ? `${iconBtn} text-primary` : iconBtn}
        >
          {track.locked ? <Lock size={10} /> : <Unlock size={10} />}
        </button>
        {track.kind === 'music' && onToggleDuck && (
          <button
            type="button"
            aria-label="Duck music under voice"
            aria-pressed={Boolean(track.duck)}
            onClick={(ev) => { ev.stopPropagation(); onToggleDuck(track); }}
            className={track.duck ? `${iconBtn} text-primary` : iconBtn}
          >
            <AudioLines size={10} />
          </button>
        )}
        {SUPPORTS_GAIN.has(track.kind) && onGainCommit && (
          <div
            role="slider"
            tabIndex={0}
            aria-label={`${track.name} gain`}
            aria-valuemin={MIN_DB}
            aria-valuemax={MAX_DB}
            aria-valuenow={track.gainDb}
            onClick={handleGainClick}
            onKeyDown={handleGainKey}
            className="relative ml-0.5 h-1 flex-1 cursor-pointer overflow-hidden rounded-pill bg-muted focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none"
          >
            <div style={{ width: `${pct}%` }} className="h-full rounded-pill bg-primary/70" />
          </div>
        )}
      </div>
    </div>
  );
}
