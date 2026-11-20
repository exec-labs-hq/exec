import type { HarnessConversationSnapshot } from '../../ui/entities/harness/model/conversation.js';
import { recoveryConversationPage, recoveryConversationTail } from './recovery-conversation-page.js';

/** In-memory conversation ledger; windows come from the shared native-paging helper. */

export interface LedgerItem {
  id: string; sequence: number; source: 'user' | 'harness' | 'host'; kind: string; turnId: string | null;
  parentItemId: null; textContent: string | null; payloadJson: string | null; contentSha256: null;
  createdAt: number; contentBlocks: never[]; contentBlocksTruncated: false;
}

export interface LedgerTurn {
  id: string; userItemId: string; ordinal: number; lifecycleState: string; terminalState: string | null;
  terminalAssistantContract: 'required'; outputDisposition: string; integrityState: 'verified';
  integrityCode: null; integrityCategory: null; integrityEventId: null; integrityDetail: null;
  settledAt: number | null; completedAt: number | null;
}

export interface Conversation {
  binding: {
    id: string; threadId: string; title: string; harnessId: string; nativeSessionId: string;
    selectedModelId: string | null; adapterVersion: string; state: string; lastSequence: number;
    createdAt: number; updatedAt: number;
  };
  items: LedgerItem[];
  turns: LedgerTurn[];
  tasks: never[];
}

export function ledgerItem(
  fields: Pick<LedgerItem, 'id' | 'sequence' | 'source' | 'kind' | 'turnId'> & Partial<LedgerItem>,
  nowSec: number,
): LedgerItem {
  return {
    parentItemId: null, textContent: null, payloadJson: null, contentSha256: null,
    createdAt: nowSec, contentBlocks: [], contentBlocksTruncated: false, ...fields,
  };
}

function turnRow(id: string, userItemId: string, ordinal: number, lifecycleState: string, settledAt: number | null): LedgerTurn {
  const done = lifecycleState === 'completed';
  return {
    id, userItemId, ordinal, lifecycleState, terminalState: done ? 'completed' : null,
    terminalAssistantContract: 'required', outputDisposition: done ? 'present' : 'pending', integrityState: 'verified',
    integrityCode: null, integrityCategory: null, integrityEventId: null, integrityDetail: null,
    settledAt, completedAt: settledAt,
  };
}

export function newConversation(id: string, threadId: string, title: string, nowSec: number, seeded: boolean): Conversation {
  const conv: Conversation = {
    binding: {
      id, threadId, title, harnessId: 'codex', nativeSessionId: `native_${id}`, selectedModelId: 'gpt-5.2-codex',
      adapterVersion: '1.0.0', state: 'idle', lastSequence: 0, createdAt: nowSec - 120, updatedAt: nowSec - 60,
    },
    items: [], turns: [], tasks: [],
  };
  if (!seeded) return conv;
  const turnId = `${id}-turn-1`, userItemId = `${id}-user-1`;
  conv.items.push(
    ledgerItem({ id: userItemId, sequence: 1, source: 'user', kind: 'user_message', turnId, textContent: 'Audit the authentication and canvas boundary.', createdAt: nowSec - 120 }, nowSec),
    ledgerItem({ id: `${id}-assistant-1`, sequence: 2, source: 'harness', kind: 'assistant_message', turnId, textContent: 'I verified the session epoch transitions and Studio host sync.', createdAt: nowSec - 60 }, nowSec),
  );
  conv.turns.push(turnRow(turnId, userItemId, 1, 'completed', nowSec - 60));
  conv.binding.lastSequence = 2;
  return conv;
}

/** Appends the user prompt and an unsettled turn; the assistant answer arrives later. */
export function beginTurn(conv: Conversation, text: string, nowSec: number): { turnId: string; userItemId: string } {
  const sequence = ++conv.binding.lastSequence;
  const turnId = `${conv.binding.id}-turn-${conv.turns.length + 1}`, userItemId = `${conv.binding.id}-u-${sequence}`;
  conv.items.push(ledgerItem({ id: userItemId, sequence, source: 'user', kind: 'user_message', turnId, textContent: text }, nowSec));
  conv.turns.push(turnRow(turnId, userItemId, conv.turns.length + 1, 'running', null));
  conv.binding.state = 'running';
  return { turnId, userItemId };
}

export function settleTurn(conv: Conversation, turnId: string, terminal: string, nowSec: number): void {
  const index = conv.turns.findIndex((turn) => turn.id === turnId);
  if (index < 0) return;
  const current = conv.turns[index]!;
  conv.turns[index] = {
    ...turnRow(turnId, current.userItemId, current.ordinal, terminal, nowSec),
    terminalState: terminal,
    outputDisposition: terminal === 'completed' ? 'present' : 'absent',
  };
  conv.binding.state = terminal === 'failed' ? 'failed' : 'idle';
}

export function completeTurn(conv: Conversation, turnId: string, nowSec: number): void {
  settleTurn(conv, turnId, 'completed', nowSec);
}

export function recordHarnessEvent(conv: Conversation, payload: Record<string, any>, nowSec: number): void {
  const seq = Number(payload.sequence ?? conv.binding.lastSequence + 1);
  const ev = (payload.event ?? {}) as Record<string, any>;
  const turnId = (payload.execTurnId ?? conv.turns.at(-1)?.id ?? `${conv.binding.id}-turn-1`) as string;
  if (ev.kind === 'phase_changed' && typeof ev.phase === 'string') {
    conv.binding.state = ev.phase === 'working' ? 'running' : ev.phase;
    return;
  }
  if (ev.kind === 'turn' && typeof ev.status === 'string') {
    if (ev.status === 'started') conv.binding.state = 'running';
    else settleTurn(conv, turnId, ev.status, nowSec);
    return;
  }
  if (ev.kind === 'error') {
    const id = String(payload.eventId ?? `err-${seq}`);
    if (conv.items.some((item) => item.id === id)) return;
    conv.binding.lastSequence = Math.max(conv.binding.lastSequence, seq);
    conv.binding.state = 'failed';
    conv.items.push(
      ledgerItem(
        {
          id,
          sequence: seq,
          source: 'harness',
          kind: 'error',
          turnId,
          textContent: typeof ev.failure?.message === 'string' ? ev.failure.message : null,
          payloadJson: JSON.stringify(ev),
        },
        nowSec,
      ),
    );
    return;
  }
  const pending = ev.kind === 'approval_request' || ev.kind === 'question' || ev.kind === 'activity';
  if (!pending && ev.kind !== 'message_completed') return;
  const id = String(pending ? ev.nativeRequestId ?? ev.itemId ?? payload.eventId ?? `item-${seq}` : ev.itemId ?? payload.eventId ?? `msg-${seq}`);
  if (conv.items.some((item) => item.id === id)) return;
  conv.binding.lastSequence = Math.max(conv.binding.lastSequence, seq);
  conv.items.push(pending
    ? ledgerItem({ id, sequence: seq, source: 'host', kind: ev.kind, turnId, payloadJson: JSON.stringify(ev) }, nowSec)
    : ledgerItem({ id, sequence: seq, source: 'harness', kind: 'assistant_message', turnId, textContent: String(ev.text ?? ''), payloadJson: JSON.stringify({ itemId: id }) }, nowSec));
}

/** Native `harness_conversation_open` and `harness_thread_restore`: the latest 1000 items. */
export function openWindow(conv: Conversation) {
  return recoveryConversationTail(asSnapshot(conv));
}

/** Native `harness_conversation_snapshot`; paging semantics live in the shared recovery helper. */
export function snapshotWindow(conv: Conversation, args: Record<string, unknown>) {
  return recoveryConversationPage(asSnapshot(conv), args);
}

// The ledger rows are built to the wire shape; this only widens the string unions.
function asSnapshot(conv: Conversation): HarnessConversationSnapshot {
  return conv as unknown as HarnessConversationSnapshot;
}
