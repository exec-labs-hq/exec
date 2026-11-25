import { useCallback, useRef, useState } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import type { Track } from 'exec-video/model';
import { IconAction } from '../../../../components/IconAction.js';
import {
  AgentGlyph,
  LayersGlyph,
  LockGlyph,
  MotionGlyph,
  UnlockGlyph,
  VideoEditorGlyph,
  VolumeGlyph,
  VolumeMutedGlyph,
} from '../../../../components/icons/index.js';
import { HEADER_COLUMN_WIDTH } from '../model/layout.js';
import { TRACK_TINT } from '../model/track-tint.js';
import { TRACK_KINDS } from './track-kinds.js';
import { TrackPopover, type TrackAudioAction } from './TrackPopover.js';

export type { TrackAudioAction } from './TrackPopover.js';

export interface TrackHeaderProps {
  readonly track: Track;
  readonly selected?: boolean | undefined;
  readonly onSelectTrack?: ((trackId: string) => void) | undefined;
  readonly onToggleMute?: ((track: Track) => void) | undefined;
  readonly onToggleLock?: ((track: Track) => void) | undefined;
  readonly onToggleDuck?: ((track: Track) => void) | undefined;
  readonly onGainCommit?: ((trackId: string, gainDb: number) => void) | undefined;
  readonly onTrackAudioAction?: ((track: Track, action: TrackAudioAction) => void) | undefined;
  readonly onRemoveTrack?: ((trackId: string) => void) | undefined;
  readonly hasClips?: boolean;
}

const MOTION_TRACK_ICONS: Readonly<Record<string, IconType>> = {
  t_backdrop: LayersGlyph,
  backdrop: LayersGlyph,
  t_main: VideoEditorGlyph,
  scenes: VideoEditorGlyph,
  t_accent: AgentGlyph,
  accents: AgentGlyph,
};

function KindTile({ track, dim = false }: { readonly track: Track; readonly dim?: boolean }) {
  const glyph = track.kind === 'motion'
    ? MOTION_TRACK_ICONS[track.id] ?? MOTION_TRACK_ICONS[track.name.trim().toLowerCase()] ?? MotionGlyph
    : TRACK_KINDS[track.kind].icon;
  return (
    <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-sm transition-opacity duration-(--duration-fast) ${TRACK_TINT.tile} ${dim ? 'opacity-40' : ''}`}>
      <Icon icon={glyph} size="xsm" color="inherit" />
    </span>
  );
}

/**
 * The rail cell of one track: its kind as a tile in the lanes' one hue (dimmed when muted), the lane's name, and
 * the two toggles an editor reaches for most, lock and mute. Pressing the tile selects the track and opens every
 * track control (volume, ducking, audio) in a floating panel.
 */
export function TrackHeader({
  track, selected = false, onSelectTrack, onToggleMute, onToggleLock, onToggleDuck, onGainCommit, onTrackAudioAction, onRemoveTrack, hasClips = false,
}: TrackHeaderProps) {
  const [open, setOpen] = useState(false);
  const tileRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const flags = [track.muted && 'muted', track.locked && 'locked'].filter(Boolean).join(', ');

  return (
    <div
      style={{ width: `${HEADER_COLUMN_WIDTH}px` }}
      onClick={(ev) => ev.stopPropagation()}
      className={`flex h-full shrink-0 items-center gap-1.5 border-r border-border-strong px-2 transition-colors duration-(--duration-fast) ${selected ? 'bg-accent' : 'bg-canvas-panel'}`}
    >
      <button
        ref={tileRef}
        type="button"
        aria-label={`${track.name} track${flags ? ` (${flags})` : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => { onSelectTrack?.(track.id); setOpen((v) => !v); }}
        className={`relative grid size-8 cursor-pointer place-items-center rounded-sm interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${open ? 'bg-accent' : ''}`}
      >
        <KindTile track={track} dim={track.muted} />
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate type-caption font-medium text-foreground">{track.name}</span>
        <div className="flex items-center">
          <IconAction
            size="compact"
            tone={track.locked ? 'active' : 'default'}
            ariaPressed={track.locked}
            label={`${track.locked ? 'Unlock' : 'Lock'} ${track.name}`}
            tooltip={track.locked ? 'Unlock track' : 'Lock track'}
            icon={track.locked ? LockGlyph : UnlockGlyph}
            onClick={() => onToggleLock?.(track)}
          />
          <IconAction
            size="compact"
            tone={track.muted ? 'active' : 'default'}
            ariaPressed={track.muted}
            label={`${track.muted ? 'Unmute' : 'Mute'} ${track.name}`}
            tooltip={track.muted ? 'Unmute track' : 'Mute track'}
            icon={track.muted ? VolumeMutedGlyph : VolumeGlyph}
            onClick={() => onToggleMute?.(track)}
          />
        </div>
      </div>
      {open && (
        <TrackPopover
          track={track} anchorRef={tileRef} icon={<KindTile track={track} />} onClose={close}
          onToggleMute={onToggleMute} onToggleLock={onToggleLock} onToggleDuck={onToggleDuck}
          onGainCommit={onGainCommit} onTrackAudioAction={onTrackAudioAction} onRemoveTrack={onRemoveTrack} hasClips={hasClips}
        />
      )}
    </div>
  );
}
