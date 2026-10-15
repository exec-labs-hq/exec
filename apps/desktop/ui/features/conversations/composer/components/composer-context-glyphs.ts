import type { IconType } from '@astryxdesign/core/Icon';
import { AtSign, Ellipsis, Frame, Group, Image, MapPin, Shapes, Type } from 'lucide-react';
import { DocumentGlyph } from '../../../../components/icons/index.js';
import type { ComposerContextGlyph } from '../model/context.js';

/** One icon per chip glyph; the neutral composer owns the mapping so callers only name a kind. */
export const CONTEXT_GLYPHS: Record<ComposerContextGlyph, IconType> = {
  document: DocumentGlyph,
  frame: Frame,
  image: Image,
  shape: Shapes,
  group: Group,
  text: Type,
  mention: AtSign,
  more: Ellipsis,
  here: MapPin,
};
