import type { ExecState } from '../../protocol/client.js';
import { GLYPH } from '../shared/theme.js';

export function statusHint(state: ExecState): string {
  switch (state) {
    case 'idle':
      return `${GLYPH.micIdle} idle   [space] talk   [r] reasoning   [q] quit`;
    case 'locked':
      return `${GLYPH.micLive} locked   [l/space] unlock   [q] quit`;
    case 'listening':
      return `${GLYPH.micLive} listening   [space] send   [q] quit`;
    case 'thinking':
    case 'acting':
      return `${GLYPH.tool} working   [space] interrupt   [r] reasoning   [q] quit`;
    case 'narrating':
      return `${GLYPH.narration} speaking   [space] interrupt   [q] quit`;
    case 'awaiting':
      return `${GLYPH.permission} awaiting   [y] yes   [n] no   [q] quit`;
    case 'error':
      return `${GLYPH.error} error   [space] talk   [q] quit`;
  }
}
