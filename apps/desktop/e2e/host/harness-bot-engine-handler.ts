import type { PlaywrightTauriHost } from './tauri-host.js';
import type { Conversation } from './workspace-conversation-ledger.js';

export interface FixtureBotIdentity {
  conversationId: string; scopeId: string; title: string; description: string;
  appearance: { preset: string; isDefault: boolean }; harnessId: string; modelId: string | null;
}

/** The fixture changes an existing bot, retaining the same ledger and identity fields. */
export function registerBotEngineHandler(
  host: PlaywrightTauriHost, bots: Map<string, FixtureBotIdentity>,
  read: (id: string) => FixtureBotIdentity | null, conversation: (id: string) => Conversation,
): void {
  host.registerHandler('harness_personal_engine_update', async args => {
    const id = String(args.conversation_id ?? '');
    const current = read(id);
    if (!current) return { ok: false, code: 'unavailable' };
    const task = host.state.tasks.find(item => item.conversationId === id);
    if (task?.archivedAt != null) return { ok: false, code: 'read_only' };
    const next = { ...current, harnessId: String(args.harness_id), modelId: typeof args.model_id === 'string' ? args.model_id : null };
    const ledger = conversation(id);
    if (ledger.binding.state === 'working') throw new Error('Wait for this bot to finish its current task.');
    bots.set(id, next);
    Object.assign(ledger.binding, { harnessId: next.harnessId, selectedModelId: next.modelId });
    if (task) Object.assign(task, { harnessDisplayName: next.harnessId, modelDisplayName: next.modelId ?? 'Default' });
    return { ok: true, identity: next };
  });
}
