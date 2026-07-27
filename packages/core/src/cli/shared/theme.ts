/**
 * Aesthetic system (TS UI guide Part 3A): one accent, restrained truecolor
 * palette, Unicode glyphs with ASCII fallback. Honors NO_COLOR.
 *
 * North star: instrument panel, not chat log — a calm cockpit HUD, one accent,
 * one moving element at a time.
 */

import type { ExecState } from '../../protocol/client.js';

const ASCII = process.env.EXEC_ASCII === '1';
export const NO_COLOR = process.env.NO_COLOR != null && process.env.NO_COLOR !== '';

const c = (hex: string): string | undefined => (NO_COLOR ? undefined : hex);

export const COLOR = {
  accent: c('#A78BFA'), // soft violet — the single accent
  accentDim: c('#6D5BA6'),
  border: c('#3A3A4D'),
  dim: c('#6B7280'),
  primary: undefined as string | undefined, // terminal default fg
  success: c('#34D399'),
  warn: c('#FBBF24'),
  error: c('#F87171'),
} as const;

function g(unicode: string, ascii: string): string {
  return ASCII ? ascii : unicode;
}

export const GLYPH = {
  brand: g('◆', '*'),
  micIdle: g('◯', 'o'),
  micLive: g('●', '*'),
  thinking: g('◉', '*'),
  tool: g('⚙', '>'),
  ok: g('✓', 'ok'),
  pending: g('·', '.'),
  permission: g('⚠', '(!)'),
  narration: g('◉', 'v'),
  history: g('⠿', '='),
  error: g('✕', 'x'),
  you: g('›', '>'),
  reasoningOpen: g('⌄', 'v'),
  reasoningClosed: g('›', '>'),
  arrow: g('◀━', '<-'),
};

export const SPINNER_FRAMES = ASCII
  ? ['|', '/', '-', '\\']
  : ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export interface StateStyle {
  glyph: string;
  word: string;
  color: string | undefined;
}

export function stateStyle(state: ExecState): StateStyle {
  switch (state) {
    case 'idle':
      return { glyph: GLYPH.micIdle, word: 'idle', color: COLOR.dim };
    case 'locked':
      return { glyph: GLYPH.micLive, word: 'locked', color: COLOR.warn };
    case 'listening':
      return { glyph: GLYPH.micLive, word: 'listening', color: COLOR.accent };
    case 'thinking':
      return { glyph: GLYPH.thinking, word: 'thinking', color: COLOR.accent };
    case 'acting':
      return { glyph: GLYPH.thinking, word: 'working', color: COLOR.accent };
    case 'narrating':
      return { glyph: GLYPH.narration, word: 'narrating', color: COLOR.accent };
    case 'awaiting':
      return { glyph: GLYPH.permission, word: 'awaiting', color: COLOR.warn };
    case 'error':
      return { glyph: GLYPH.error, word: 'error', color: COLOR.error };
  }
}
