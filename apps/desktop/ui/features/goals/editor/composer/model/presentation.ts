import {
  BrainstormModeGlyph,
  CommentModeGlyph,
} from '../../../../../components/icons/index.js';

import type { ComposerMode } from './contracts.js';

export const MODES: Array<{
  mode: ComposerMode;
  label: string;
  accessibleLabel: string;
  glyph: typeof CommentModeGlyph;
}> = [
  { mode: 'comment', label: 'Comment', accessibleLabel: 'Add a comment', glyph: CommentModeGlyph },
  { mode: 'brainstorm', label: 'Plan with AI', accessibleLabel: 'Plan with AI', glyph: BrainstormModeGlyph },
];

export const PLACEHOLDER: Record<ComposerMode, string> = {
  comment: 'Comment on this plan...',
  brainstorm: 'Ask an agent about this plan...',
};
