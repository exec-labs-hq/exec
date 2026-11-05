import type { PersonalContent } from './personal-types.js';

/**
 * The one assistant message that carries the copy and fork footer: the latest reply, once the agent has
 * stopped. Earlier replies stay clean, and nothing shows under a reply that is still being written.
 */
export function footerMessageId(content: readonly PersonalContent[], working: boolean): string | null {
  if (working) return null;
  for (let index = content.length - 1; index >= 0; index -= 1) {
    const entry = content[index]!;
    if (entry.kind === 'message' && entry.role === 'assistant') return entry.id;
  }
  return null;
}
