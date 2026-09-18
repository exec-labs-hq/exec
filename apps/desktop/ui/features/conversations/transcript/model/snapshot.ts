import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type {
  HarnessLedgerItem,
  HarnessLedgerTurn,
  HarnessSubagentTask,
} from '../../../../entities/harness/model/ledger.js';

export function snapshotForConversationCache(
  initialSnapshot: HarnessConversationSnapshot | undefined,
  conversationId: string,
  state: string,
  lastSequence: number,
  items: HarnessLedgerItem[],
  turns: HarnessLedgerTurn[],
  tasks: HarnessSubagentTask[],
): HarnessConversationSnapshot {
  const baseBinding = initialSnapshot?.binding;
  const binding = baseBinding ? {
    ...baseBinding,
    state,
    lastSequence,
    updatedAt: Date.now(),
  } : {
    id: conversationId,
    threadId: '',
    title: '',
    harnessId: '',
    nativeSessionId: null,
    selectedModelId: null,
    adapterVersion: null,
    state,
    lastSequence,
    createdAt: 0,
    updatedAt: Date.now(),
  };
  return { binding, items, turns, tasks };
}
