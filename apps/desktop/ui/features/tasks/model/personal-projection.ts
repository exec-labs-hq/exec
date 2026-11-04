import type { HarnessLedgerItem } from '../../../entities/harness/model/ledger.js';

export interface PersonalMessage {
  readonly kind: 'message';
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

/** Only canonical conversation text crosses the personal presentation boundary. */
export function projectPersonalContent(items: readonly HarnessLedgerItem[]): PersonalMessage[] {
  return items.flatMap((item): PersonalMessage[] => {
    if (item.parentItemId !== null || !item.textContent) return [];
    const human = item.kind === 'user_message' && item.source === 'user'
      && (item.contentOrigin === undefined || item.contentOrigin === 'human_provided');
    const assistant = item.kind === 'assistant_message' && item.source === 'harness'
      && (item.contentOrigin === undefined || item.contentOrigin === 'harness_generated');
    return human || assistant
      ? [{ kind: 'message', id: item.id, role: human ? 'user' : 'assistant', text: item.textContent }]
      : [];
  });
}

/** Copy, export and notice producers accept only the allowlisted projection. */
export function serializePersonalContent(content: readonly PersonalMessage[]): string {
  return content.map((message) => message.text).join('\n\n');
}
