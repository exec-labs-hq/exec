import type { IconType } from '@astryxdesign/core/Icon';
import type { TrackKind } from 'exec-video/model';
import { CaptionsGlyph, LayersGlyph, MicGlyph, MotionGlyph, MusicGlyph, PreviewGlyph, VolumeGlyph } from '../../../../components/icons/index.js';

export const TRACK_KINDS: Readonly<Record<TrackKind, { label: string; icon: IconType }>> = {
  video: { label: 'Video', icon: PreviewGlyph },
  overlay: { label: 'Overlay', icon: LayersGlyph },
  motion: { label: 'Motion', icon: MotionGlyph },
  music: { label: 'Music', icon: MusicGlyph },
  voice: { label: 'Voice', icon: MicGlyph },
  sfx: { label: 'Sound effects', icon: VolumeGlyph },
  caption: { label: 'Captions', icon: CaptionsGlyph },
};
