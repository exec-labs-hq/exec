import type { IconType } from '@astryxdesign/core/Icon';
import { CaptionsGlyph, ImageFileGlyph, MicGlyph, MusicGlyph, SoundEffectGlyph } from '../../../../components/icons/index.js';
import type { MediaCatalogKind } from '../../../../platform/tauri/studio/media-models.js';

/** The glyph for each kind of generated media, for its tab and for a model whose maker has no logo. */
export const KIND_GLYPH: Readonly<Record<MediaCatalogKind, IconType>> = {
  image: ImageFileGlyph,
  music: MusicGlyph,
  voice: MicGlyph,
  sfx: SoundEffectGlyph,
  transcribe: CaptionsGlyph,
};
