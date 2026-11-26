import type { ComponentProps } from 'react';
import { MAX_TRACKS, MAX_VIDEO_OVERLAY_LAYERS, type Track, type TrackKind } from 'exec-video/model';
import { ChevronLeftGlyph } from '../../../../components/icons/index.js';
import { MenuDivider, PopoverMenu, PopoverMenuRow } from '../../../../components/menu/PopoverMenu.js';
import { canAddTrackKind } from '../model/move-to-new-track.js';
import { TRACK_KINDS } from './track-kinds.js';

export interface TrackCreation {
  readonly tracks: readonly Track[];
  readonly onAdd: (kind: TrackKind) => void;
}

interface TrackPickerProps extends Pick<ComponentProps<typeof PopoverMenu>, 'target' | 'trigger' | 'onDismiss' | 'placement'> {
  readonly trackCreation: TrackCreation;
  readonly onBack?: () => void;
}

export function TrackPicker({ trackCreation: { tracks, onAdd }, onBack, ...menu }: TrackPickerProps) {
  if (!menu.target) return null;
  return (
    <PopoverMenu {...menu} width={224} ariaLabel="Add track">
      {onBack && <>
        <PopoverMenuRow label="Back to Add" icon={ChevronLeftGlyph} density="compact" onClick={onBack} />
        <MenuDivider />
      </>}
      {(Object.keys(TRACK_KINDS) as TrackKind[]).map((kind) => (
        <PopoverMenuRow key={kind} {...TRACK_KINDS[kind]} density="compact" disabled={!canAddTrackKind(tracks, kind)}
          onClick={() => { menu.onDismiss(); onAdd(kind); menu.trigger()?.focus(); }} />
      ))}
      {!canAddTrackKind(tracks, 'video') && (
        <p className="px-2 py-1 type-hint normal-case tracking-normal text-muted-foreground">
          {tracks.length >= MAX_TRACKS ? `Limit of ${MAX_TRACKS} tracks reached.` : `Limit of ${MAX_VIDEO_OVERLAY_LAYERS} video and overlay tracks.`}
        </p>
      )}
    </PopoverMenu>
  );
}
