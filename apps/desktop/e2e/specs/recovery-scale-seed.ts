import type { HarnessConversationSnapshot } from '../../ui/entities/harness/model/conversation.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';
import { recoveryConversationPage, recoveryConversationTail } from '../host/recovery-conversation-page.js';

/** A per-test durable ledger with native page projections, without claiming DOM virtualization. */
export async function seedRecoveryScaleConversation(host: PlaywrightTauriHost, count = 1200) {
  const source = structuredClone(await host.invoke('console', 'harness_conversation_open', {
    conversation_id: 'conv-main',
  })) as HarnessConversationSnapshot;
  const user = source.items[0]!;
  const assistant = source.items[1]!;
  const turn = source.turns[0]!;
  source.items = [];
  source.turns = [];
  for (let ordinal = 1; ordinal <= count; ordinal++) {
    const turnId = `scale-turn-${ordinal}`;
    const userId = `scale-user-${ordinal}`;
    source.items.push(
      { ...user, id: userId, sequence: ordinal * 2 - 1, turnId, textContent: `Scale request #${ordinal}` },
      { ...assistant, id: `scale-assistant-${ordinal}`, sequence: ordinal * 2, turnId,
        textContent: `Scale response #${ordinal}: confirmed bounded layout and readable history.` },
    );
    source.turns.push({ ...turn, id: turnId, userItemId: userId, ordinal });
  }
  source.binding.lastSequence = count * 2;
  // The fixture's underlying ledger is larger than any native open/restore page.
  host.overrideCommand('harness_conversation_open', () => recoveryConversationTail(source));
  host.overrideCommand('harness_thread_restore', () => ({ conversation: recoveryConversationTail(source) }));
  host.overrideCommand('harness_conversation_snapshot', (args) => recoveryConversationPage(source, args));
  return source;
}
